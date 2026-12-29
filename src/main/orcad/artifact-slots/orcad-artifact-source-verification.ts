import { createHash, type Hash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ORCAD_VERSION,
  ORCAD_VERSION_FILENAME,
  orcadIdentityFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  fileSignature,
  fileSignatureFromStat,
  writeOrcadArtifactVerificationRecord,
  type FileSignature,
  type OrcadArtifactVerificationRecord
} from './orcad-artifact-verification-record'

const HASH_BUFFER_BYTES = 256 * 1024
const OPEN_READ_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

export type ArtifactSource = { filename: string; path: string; executable?: boolean }
export type ExpectedSha256 = { sha256: string; label: string }
type SignedSource = OrcadArtifactVerificationRecord['sources'][number]
type RecordedSlot = NonNullable<OrcadArtifactVerificationRecord['slot']>
type ArtifactIdentity = {
  fullVersion: string
  contentDigest: string
  sourceHashes: Map<string, string>
  /** Null when any source changed too recently to trust its signature. */
  signed: SignedSource[] | null
}

/** Read each source once for manifest/identity hashes; reuse only unchanged recorded signatures. */
export async function verifiedArtifactIdentity(
  sources: ArtifactSource[],
  expected: Map<string, ExpectedSha256>,
  record: OrcadArtifactVerificationRecord | null,
  nowMs: number
): Promise<ArtifactIdentity> {
  const signatures = await Promise.all(sources.map((source) => fileSignature(source.path, nowMs)))
  const reusable =
    record !== null &&
    record.sources.length === sources.length &&
    sources.every((source, index) => {
      const entry = record.sources[index]
      const signature = signatures[index]
      return (
        entry?.filename === source.filename &&
        entry.path === source.path &&
        signature?.settled === true &&
        entry.signature === signature.signature &&
        entry.sha256 === expected.get(source.filename)?.sha256
      )
    })
  if (record && reusable) {
    return {
      fullVersion: `${ORCAD_VERSION}+${record.contentDigest}`,
      contentDigest: record.contentDigest,
      sourceHashes: new Map(record.sources.map((entry) => [entry.filename, entry.sha256])),
      signed: record.sources
    }
  }
  const buffer = Buffer.allocUnsafe(HASH_BUFFER_BYTES)
  const combined = createHash('sha256')
  const sourceOptions: { combined?: Hash; retryBusyOpen: boolean } = {
    retryBusyOpen: process.platform === 'win32'
  }
  const identityFilenames = new Set(orcadIdentityFilenames(sources.map((s) => s.filename)))
  const sourceHashes = new Map<string, string>()
  const signed: SignedSource[] = []
  for (const [index, source] of sources.entries()) {
    const want = expected.get(source.filename)
    if (!want) {
      throw new Error(`Packaged orcad template manifest omits ${source.filename}`)
    }
    sourceOptions.combined = identityFilenames.has(source.filename) ? combined : undefined
    const hashed = await hashArtifactFile(source.path, buffer, nowMs, sourceOptions)
    if (!hashed || hashed.sha256 !== want.sha256) {
      throw new Error(
        `${want.label} checksum mismatch: expected ${want.sha256}, got ${hashed?.sha256 ?? 'missing'}`
      )
    }
    sourceHashes.set(source.filename, hashed.sha256)
    const signature = signatures[index]
    if (signature?.settled && hashed.signature.signature === signature.signature) {
      signed.push({
        filename: source.filename,
        path: source.path,
        signature: hashed.signature.signature,
        sha256: hashed.sha256
      })
    }
  }
  const contentDigest = combined.digest('hex').slice(0, 12)
  return {
    fullVersion: `${ORCAD_VERSION}+${contentDigest}`,
    contentDigest,
    sourceHashes,
    signed: signed.length === sources.length ? signed : null
  }
}

type HashedFile = {
  sha256: string
  signature: FileSignature
}

async function hashArtifactFile(
  path: string,
  buffer: Buffer,
  nowMs: number,
  options?: { combined?: Hash; noFollow?: boolean; retryBusyOpen?: boolean }
): Promise<HashedFile | null> {
  const own = createHash('sha256')
  const flags = options?.noFollow ? OPEN_READ_NOFOLLOW : constants.O_RDONLY
  try {
    let file: FileHandle
    try {
      file = await open(path, flags)
    } catch (error) {
      if (
        !options?.retryBusyOpen ||
        !(error instanceof Error && 'code' in error && error.code === 'EBUSY')
      ) {
        return null
      }
      // Share one retry across the template and never replay bytes already hashed.
      options.retryBusyOpen = false
      await delay(150)
      file = await open(path, flags)
    }
    try {
      const before = fileSignatureFromStat(await file.stat({ bigint: true }), nowMs)
      if (!before) {
        return null
      }
      if (options?.noFollow && !constants.O_NOFOLLOW) {
        const link = await fileSignature(path, nowMs)
        if (!link || link.signature !== before.signature) {
          return null
        }
      }
      while (true) {
        const { bytesRead } = await file.read(buffer, 0, buffer.length, null)
        if (bytesRead === 0) {
          break
        }
        const chunk = buffer.subarray(0, bytesRead)
        options?.combined?.update(chunk)
        own.update(chunk)
      }
      const after = fileSignatureFromStat(await file.stat({ bigint: true }), nowMs)
      if (!after || after.signature !== before.signature) {
        return null
      }
      return { sha256: own.digest('hex'), signature: after }
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}

export function sameHashes(
  record: OrcadArtifactVerificationRecord,
  sourceHashes: Map<string, string>
): boolean {
  return (
    record.sources.length === sourceHashes.size &&
    record.sources.every((entry) => sourceHashes.get(entry.filename) === entry.sha256)
  )
}

export async function slotMatchesRecord(
  dir: string,
  fullVersion: string,
  sources: ArtifactSource[],
  recorded: RecordedSlot | null,
  nowMs: number
): Promise<boolean> {
  if (recorded?.path !== dir || recorded.files.length !== sources.length) {
    return false
  }
  try {
    if ((await readFile(join(dir, ORCAD_VERSION_FILENAME), 'utf8')).trim() !== fullVersion) {
      return false
    }
  } catch {
    return false
  }
  const signatures = await Promise.all(
    sources.map((source) => fileSignature(join(dir, source.filename), nowMs))
  )
  return sources.every((source, index) => {
    const entry = recorded.files[index]
    const signature = signatures[index]
    return (
      entry?.filename === source.filename &&
      signature?.settled === true &&
      entry.signature === signature.signature
    )
  })
}

export function recordedSlotFromSignatures(
  dir: string,
  sources: ArtifactSource[],
  signatures: Record<string, FileSignature>
): RecordedSlot | null {
  const files: RecordedSlot['files'] = []
  for (const source of sources) {
    const signature = signatures[source.filename]
    if (!signature?.settled) {
      return null
    }
    files.push({ filename: source.filename, signature: signature.signature })
  }
  return { path: dir, files }
}

export async function rememberVerification(
  targetRoot: string,
  previous: OrcadArtifactVerificationRecord | null,
  identity: ArtifactIdentity,
  slot: RecordedSlot | null,
  write: typeof writeOrcadArtifactVerificationRecord = writeOrcadArtifactVerificationRecord
): Promise<void> {
  if (!identity.signed) {
    return
  }
  const next: OrcadArtifactVerificationRecord = {
    version: 1,
    contentDigest: identity.contentDigest,
    sources: identity.signed,
    slot
  }
  if (previous && JSON.stringify(previous) === JSON.stringify(next)) {
    return
  }
  await write(targetRoot, next)
}

/** Verify slot hashes via O_NOFOLLOW handles and return their hash-bound signatures. */
export async function verifyCompleteArtifact(
  dir: string,
  fullVersion: string,
  sources: { filename: string }[],
  sourceHashes: Map<string, string>,
  nowMs: number
): Promise<Record<string, FileSignature> | null> {
  try {
    if ((await readFile(join(dir, ORCAD_VERSION_FILENAME), 'utf8')).trim() !== fullVersion) {
      return null
    }
    const buffer = Buffer.allocUnsafe(HASH_BUFFER_BYTES)
    const signatures: Record<string, FileSignature> = Object.create(null)
    for (const source of sources) {
      const hashed = await hashArtifactFile(join(dir, source.filename), buffer, nowMs, {
        noFollow: true
      })
      if (!hashed || hashed.sha256 !== sourceHashes.get(source.filename)) {
        return null
      }
      signatures[source.filename] = hashed.signature
    }
    return signatures
  } catch {
    return null
  }
}
