import { createHash, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import {
  ORCAD_VERSION,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  fileSignature,
  writeOrcadArtifactVerificationRecord,
  type OrcadArtifactVerificationRecord
} from './orcad-artifact-verification-record'
import { fileSha256 } from '../../node-runtime/pinned-runtime-materializer'
import {
  ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME,
  ORCAD_BROWSER_DRIVER_DIRNAME,
  orcadAgentBrowserNativeName,
  orcadAgentBrowserTargetName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'

export type ArtifactSource = {
  filename: string
  path: string
  executable?: boolean
  nestedBrowser?: boolean
}

export function artifactSlotPath(dir: string, source: ArtifactSource): string {
  return source.nestedBrowser
    ? join(dir, ORCAD_BROWSER_DRIVER_DIRNAME, source.filename)
    : join(dir, source.filename)
}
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
  nowMs: number,
  /** Avoid stat calls when records are disabled. */
  sign = true
): Promise<ArtifactIdentity> {
  const signatures = sign
    ? await Promise.all(sources.map((source) => fileSignature(source.path, nowMs)))
    : sources.map(() => null)
  const reusable =
    record?.version === 2 &&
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
  const combined = createHash('sha256')
  const sourceHashes = new Map<string, string>()
  const signed: SignedSource[] = []
  for (const [index, source] of sources.entries()) {
    const want = expected.get(source.filename)
    if (!want) {
      throw new Error(`Packaged orcad template manifest omits ${source.filename}`)
    }
    const actual = await hashSourceInto(source.path, combined)
    if (actual !== want.sha256) {
      throw new Error(
        `${want.label} checksum mismatch: expected ${want.sha256}, got ${actual ?? 'missing'}`
      )
    }
    sourceHashes.set(source.filename, actual)
    const signature = signatures[index]
    if (signature?.settled) {
      signed.push({
        filename: source.filename,
        path: source.path,
        signature: signature.signature,
        sha256: actual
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

async function hashSourceInto(path: string, combined: Hash): Promise<string | null> {
  const own = createHash('sha256')
  try {
    for await (const chunk of createReadStream(path)) {
      combined.update(chunk)
      own.update(chunk)
    }
  } catch {
    return null
  }
  return own.digest('hex')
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
    sources.map((source) => fileSignature(artifactSlotPath(dir, source), nowMs))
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

export async function signSlot(
  dir: string,
  sources: ArtifactSource[],
  nowMs: number
): Promise<RecordedSlot | null> {
  const signatures = await Promise.all(
    sources.map((source) => fileSignature(artifactSlotPath(dir, source), nowMs))
  )
  const files: RecordedSlot['files'] = []
  for (const [index, source] of sources.entries()) {
    const signature = signatures[index]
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
  slot: RecordedSlot | null
): Promise<void> {
  if (!identity.signed) {
    return
  }
  const next: OrcadArtifactVerificationRecord = {
    version: 2,
    contentDigest: identity.contentDigest,
    sources: identity.signed,
    slot
  }
  if (previous && JSON.stringify(previous) === JSON.stringify(next)) {
    return
  }
  await writeOrcadArtifactVerificationRecord(targetRoot, next)
}

export async function isCompleteArtifact(
  dir: string,
  fullVersion: string,
  sources: ArtifactSource[],
  sourceHashes: Map<string, string>
): Promise<boolean> {
  try {
    if ((await readFile(join(dir, ORCAD_VERSION_FILENAME), 'utf8')).trim() !== fullVersion) {
      return false
    }
    for (const source of sources) {
      if ((await fileSha256(artifactSlotPath(dir, source))) !== sourceHashes.get(source.filename)) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

type VerifiedBrowserDriver = { filename: string; sha256: string; nested: boolean }

export async function browserPayloadMatches(
  dir: string,
  target: NodeRuntimeTarget,
  browser?: VerifiedBrowserDriver
): Promise<boolean> {
  const browserDir = join(dir, ORCAD_BROWSER_DRIVER_DIRNAME)
  const windows = process.platform === 'win32' || target.startsWith('win32-')
  try {
    if (browser?.nested) {
      if (!(await lstat(browserDir)).isDirectory()) {
        return false
      }
      const receipt = join(browserDir, ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME)
      return (
        (await lstat(receipt)).isFile() &&
        (await isExecutableFile(join(browserDir, browser.filename), windows)) &&
        (await readFile(receipt, 'utf8')).trim() === browser.sha256
      )
    }
    if (!(await pathIsAbsent(browserDir))) {
      return false
    }
    // Legacy Linux runtimes probe both libc filenames in the slot root.
    const [platform, arch] = target.split('-')
    if (platform === 'linux') {
      const alternateLibc = target.endsWith('-musl') ? 'glibc' : 'musl'
      const alternate = orcadAgentBrowserNativeName(platform, arch, alternateLibc)
      if (!(await pathIsAbsent(join(dir, alternate)))) {
        return false
      }
    }
    const path = join(dir, orcadAgentBrowserTargetName(target))
    return browser ? await isExecutableFile(path, windows) : await pathIsAbsent(path)
  } catch {
    return false
  }
}

async function isExecutableFile(path: string, windows: boolean): Promise<boolean> {
  const info = await lstat(path)
  return info.isFile() && (windows || (info.mode & 0o111) !== 0)
}

async function pathIsAbsent(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
  }
}
