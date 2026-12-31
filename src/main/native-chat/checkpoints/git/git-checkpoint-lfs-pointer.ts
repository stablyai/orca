import { lstat, open } from 'node:fs/promises'
import { gitExecFileAsyncBuffer } from '../../../git/command-runner/git-exec-file'
import {
  buildCheckpointEnv,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import {
  MAX_LFS_POINTER_SCAN_BYTES,
  parseGitLfsPointer
} from '../../../git/objects/git-lfs-pointer'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

const CAT_FILE_BATCH_CHECK_CHUNK_SIZE = 2000
const CAT_FILE_BATCH_CONTENT_CHUNK_SIZE = 500

const GIT_OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const BATCH_CHECK_LINE_RE = /^(blob|tree|commit|tag) (\d+) ((?:[0-9a-f]{40}|[0-9a-f]{64}))$/
const BATCH_HEADER_RE = /^((?:[0-9a-f]{40}|[0-9a-f]{64})) (blob|tree|commit|tag) (\d+)$/

export function classifyCheckpointEntryMode(mode: string): 'regular' | 'skip' {
  if (mode === '120000' || mode === '160000') {
    return 'skip'
  }
  if (/^100[0-7]{3}$/.test(mode)) {
    return 'regular'
  }
  throw new Error(`Unexpected checkpoint tree entry mode "${mode}".`)
}

export function isGitLfsPointer(bytes: Buffer): boolean {
  return parseGitLfsPointer(bytes) !== null
}

/** Parse binary `git cat-file --batch` stdout by exact byte offsets and collect OIDs of LFS pointer blobs. */
export function parseCatFileBatchPointers(
  stdout: Buffer,
  expectedOids: readonly string[],
  pointerOids: Set<string>
): void {
  let offset = 0
  for (let i = 0; i < expectedOids.length; i++) {
    const expectedOid = expectedOids[i]!
    if (offset >= stdout.length) {
      throw new Error(
        `Truncated git cat-file --batch output before checkpoint blob "${expectedOid}".`
      )
    }
    const headerEnd = stdout.indexOf(0x0a, offset)
    if (headerEnd === -1) {
      throw new Error(`Malformed git cat-file --batch header for checkpoint blob "${expectedOid}".`)
    }
    const header = stdout.subarray(offset, headerEnd).toString('utf8')
    const match = BATCH_HEADER_RE.exec(header)
    if (!match || match[1] !== expectedOid || match[2] !== 'blob') {
      throw new Error(
        `Unexpected git cat-file --batch header for checkpoint blob "${expectedOid}": ${header}`
      )
    }
    const size = Number(match[3]!)
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_LFS_POINTER_SCAN_BYTES) {
      throw new Error(
        `Unexpected git cat-file --batch size for checkpoint blob "${expectedOid}": ${match[3]}`
      )
    }
    const bodyStart = headerEnd + 1
    const bodyEnd = bodyStart + size
    if (bodyEnd >= stdout.length || stdout[bodyEnd] !== 0x0a) {
      throw new Error(
        `Truncated or unterminated git cat-file --batch body for checkpoint blob "${expectedOid}".`
      )
    }
    if (isGitLfsPointer(stdout.subarray(bodyStart, bodyEnd))) {
      pointerOids.add(expectedOid)
    }
    offset = bodyEnd + 1
  }
  if (offset !== stdout.length) {
    throw new Error(
      `Unexpected trailing bytes in git cat-file --batch output (${stdout.length - offset} bytes).`
    )
  }
}

/** Return the subset of `oids` that decode as Git LFS pointer blobs without reading large blobs. */
export async function findGitLfsPointerBlobOids(
  topTarget: CheckpointGitTarget,
  oids: readonly string[]
): Promise<Set<string>> {
  const uniqueOids: string[] = []
  const seen = new Set<string>()
  for (const oid of oids) {
    if (!GIT_OID_RE.test(oid)) {
      throw new Error(`Cannot inspect invalid checkpoint blob OID "${oid}".`)
    }
    if (!seen.has(oid)) {
      seen.add(oid)
      uniqueOids.push(oid)
    }
  }
  if (uniqueOids.length === 0) {
    return new Set()
  }

  const smallBlobOids: string[] = []
  for (let start = 0; start < uniqueOids.length; start += CAT_FILE_BATCH_CHECK_CHUNK_SIZE) {
    const chunk = uniqueOids.slice(start, start + CAT_FILE_BATCH_CHECK_CHUNK_SIZE)
    const stdin = `${chunk.join('\n')}\n`
    const result = await runCheckpointGit(
      topTarget,
      ['cat-file', '--batch-check=%(objecttype) %(objectsize) %(objectname)'],
      {
        stdin,
        maxBuffer: Math.max(chunk.length * 128 + 64 * 1024, 1024 * 1024)
      }
    )
    const lines = result.stdout.split(/\r?\n/)
    if (lines.at(-1) === '') {
      lines.pop()
    }
    if (lines.length !== chunk.length) {
      throw new Error(
        `Incomplete git cat-file --batch-check output: expected ${chunk.length} objects, got ${lines.length}.`
      )
    }
    for (let i = 0; i < chunk.length; i++) {
      const expectedOid = chunk[i]!
      const line = lines[i]!
      const match = BATCH_CHECK_LINE_RE.exec(line)
      if (!match || match[3] !== expectedOid) {
        throw new Error(
          `Could not inspect checkpoint object "${expectedOid}" during restore: ${line}`
        )
      }
      const type = match[1]!
      const size = Number(match[2]!)
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`Invalid object size for checkpoint object "${expectedOid}": ${match[2]}`)
      }
      if (type === 'blob' && size > 0 && size <= MAX_LFS_POINTER_SCAN_BYTES) {
        smallBlobOids.push(expectedOid)
      }
    }
  }
  if (smallBlobOids.length === 0) {
    return new Set()
  }

  const wslDistro = checkpointWslDistro(topTarget.cwd, topTarget.wslDistro)
  const pointerOids = new Set<string>()
  for (let start = 0; start < smallBlobOids.length; start += CAT_FILE_BATCH_CONTENT_CHUNK_SIZE) {
    const chunk = smallBlobOids.slice(start, start + CAT_FILE_BATCH_CONTENT_CHUNK_SIZE)
    const stdin = `${chunk.join('\n')}\n`
    const { stdout } = await gitExecFileAsyncBuffer(['cat-file', '--batch'], {
      cwd: topTarget.cwd,
      ...(wslDistro ? { wslDistro } : {}),
      ...(topTarget.signal ? { signal: topTarget.signal } : {}),
      ...(topTarget.timeoutMs !== undefined ? { timeout: topTarget.timeoutMs } : {}),
      env: buildCheckpointEnv(),
      stdin,
      maxBuffer: chunk.length * (MAX_LFS_POINTER_SCAN_BYTES + 128) + 64 * 1024,
      admissionTier: 'interactive'
    })
    parseCatFileBatchPointers(stdout, chunk, pointerOids)
  }
  return pointerOids
}

/** True when the worktree path is absent or already holds pointer text, so writing a pointer blob there loses no payload. */
export async function worktreeHoldsNoLfsPayload(
  topLevel: string,
  relPath: string,
  wslDistro: string | undefined
): Promise<boolean> {
  const resolved = resolveContainedHostTarget(topLevel, relPath, wslDistro)
  if (!resolved) {
    return false
  }
  try {
    const info = await lstat(resolved.hostPath)
    if (!info.isFile() || info.size === 0 || info.size > MAX_LFS_POINTER_SCAN_BYTES) {
      return false
    }
    const handle = await open(resolved.hostPath, 'r')
    try {
      const buffer = Buffer.alloc(MAX_LFS_POINTER_SCAN_BYTES + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return isGitLfsPointer(buffer.subarray(0, bytesRead))
    } finally {
      await handle.close()
    }
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}
