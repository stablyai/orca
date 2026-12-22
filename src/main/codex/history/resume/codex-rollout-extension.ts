import { randomUUID } from 'node:crypto'
import { constants, createWriteStream, type BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { sameFile } from '../bridges/codex-legacy-session-copy-name-ops'
import { rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import { linkStagedRollout } from '../rollouts/codex-rollout-copy'
import { removeStagedCopy } from '../rollouts/codex-rollout-staged-copy'
import { startCodexThreadLockProbe, WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'

type Snapshot = { path: string; stats: BigIntStats }
type Check = () => void

async function snapshot(path: string): Promise<Snapshot> {
  const stats = await lstat(path, { bigint: true })
  if (!stats.isFile()) {
    throw new Error('Linked or irregular history entry')
  }
  return { path, stats }
}

function unchanged(a: BigIntStats, b: BigIntStats): boolean {
  return sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}

async function* bytes({ path, stats }: Snapshot, check: Check, offset = 0): AsyncGenerator<Buffer> {
  const file = await open(path, 'r')
  try {
    if (!unchanged(stats, await file.stat({ bigint: true }))) {
      throw new Error('History changed before comparison')
    }
    const size = Number(stats.size)
    while (offset < size) {
      check()
      const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, size - offset))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      check()
      if (!bytesRead) {
        throw new Error('History truncated during comparison')
      }
      offset += bytesRead
      yield buffer.subarray(0, bytesRead)
    }
  } finally {
    await file.close()
  }
}

async function* decoded(file: Snapshot, check: Check): AsyncGenerator<Buffer> {
  const raw = bytes(file, check)
  if (!isZstdTranscriptPath(file.path)) {
    yield* raw
    return
  }
  for await (const chunk of zstdTranscriptStream(Readable.from(raw))) {
    check()
    yield chunk
  }
}

async function compareRollouts(
  source: Snapshot,
  target: Snapshot,
  check: Check
): Promise<'equal' | 'extend' | 'keep'> {
  const incoming = decoded(source, check)
  let rest: Buffer = Buffer.alloc(0)
  try {
    for await (const chunk of decoded(target, check)) {
      let offset = 0
      while (offset < chunk.length) {
        if (!rest.length) {
          const next = await incoming.next()
          if (next.done) {
            return 'keep'
          }
          rest = next.value
        }
        const n = Math.min(chunk.length - offset, rest.length)
        if (!chunk.subarray(offset, offset + n).equals(rest.subarray(0, n))) {
          return 'keep'
        }
        rest = rest.subarray(n)
        offset += n
      }
    }
    let end = rest.at(-1)
    // Finish decoding before publishing, including the final frame and line.
    for await (const chunk of incoming) {
      end = chunk.at(-1)
    }
    return end === undefined ? 'equal' : end === 10 ? 'extend' : 'keep'
  } finally {
    await incoming.return(undefined)
  }
}

export class IncompleteHistoryError extends Error {}

export async function currentRollout(path: string, check: Check): Promise<string> {
  if (isZstdTranscriptPath(path)) {
    return path
  }
  try {
    const compressed = await snapshot(rolloutTwinPath(path))
    if ((await compareRollouts(compressed, await snapshot(path), check)) === 'extend') {
      return compressed.path
    }
  } catch {
    // A missing or unreadable archive must not hide the plain file Codex opens.
    check()
  }
  return path
}

export type RolloutExtension = { source: Snapshot; target: Snapshot }

export async function findCodexRolloutExtension(
  sourcePath: string,
  targetPath: string,
  mode: 'move' | 'return',
  check: Check
): Promise<RolloutExtension | null> {
  const [source, target] = await Promise.all([snapshot(sourcePath), snapshot(targetPath)])
  check()
  if (sameFile(source.stats, target.stats)) {
    return null
  }
  // Only a return needs proof of equality before adding later segments.
  if (
    mode === 'move' &&
    !isZstdTranscriptPath(sourcePath) &&
    !isZstdTranscriptPath(targetPath) &&
    source.stats.size <= target.stats.size
  ) {
    return null
  }
  const comparison = await compareRollouts(source, target, check)
  if (comparison === 'equal') {
    return null
  }
  if (comparison === 'keep') {
    throw new Error('No complete history extension')
  }
  return { source, target }
}

// Keep incomplete lines across reads so a concurrent append can land between blocks.
async function* missingLines(
  { source, target }: RolloutExtension,
  check: Check
): AsyncGenerator<Buffer> {
  const offset = Number(target.stats.size)
  const compressed = isZstdTranscriptPath(source.path)
  const chunks = compressed ? decoded(source, check) : bytes(source, check, offset)
  let skip = compressed ? offset : 0
  let pending: Buffer[] = []
  for await (const chunk of chunks) {
    if (skip >= chunk.length) {
      skip -= chunk.length
      continue
    }
    const data = chunk.subarray(skip)
    skip = 0
    const end = data.lastIndexOf(10) + 1
    if (end) {
      const lines = data.subarray(0, end)
      yield pending.length ? Buffer.concat([...pending, lines]) : lines
      pending = []
    }
    if (end < data.length) {
      pending.push(data.subarray(end))
    }
  }
  if (pending.length || skip) {
    throw new Error('Incomplete history extension')
  }
}

async function appendHistory(item: RolloutExtension, check: Check): Promise<void> {
  let started = false
  try {
    const handle = await open(item.target.path, constants.O_WRONLY | constants.O_APPEND)
    try {
      if (!unchanged(item.target.stats, await handle.stat({ bigint: true }))) {
        throw new Error('History changed during transfer')
      }
      for await (const lines of missingLines(item, check)) {
        check()
        started = true
        const { bytesWritten } = await handle.write(lines)
        if (bytesWritten !== lines.length) {
          throw new Error('Short history write')
        }
      }
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (started) {
      throw new IncompleteHistoryError('History append interrupted', { cause: error })
    }
    throw error
  }
}

async function addPlainHistory({ source, target }: RolloutExtension, check: Check): Promise<void> {
  const temp = join(dirname(target.path), `.orca-backfill-${randomUUID()}.tmp`)
  try {
    await pipeline(decoded(source, check), createWriteStream(temp, { flags: 'wx', mode: 0o600 }))
    if (!unchanged(target.stats, (await snapshot(target.path)).stats)) {
      throw new Error('History changed during transfer')
    }
    check()
    const result = await linkStagedRollout(temp, rolloutTwinPath(target.path), () => {
      check()
      return true
    })
    if (result !== 'copied') {
      throw new Error('History changed during transfer')
    }
  } finally {
    await removeStagedCopy(temp)
  }
}

export async function writeCodexRolloutExtensions(
  extensions: RolloutExtension[],
  home: string,
  threadId: string,
  assertCurrent: Check,
  onFailure: (error: unknown) => void
): Promise<void> {
  if (!extensions.length) {
    return
  }
  assertCurrent()
  const ids = [threadId]
  const hold = await startCodexThreadLockProbe(
    [join(home, WRITER_LOCKS)],
    true,
    ids,
    undefined,
    ids
  )
  if (hold?.answer !== 'ready') {
    onFailure(new Error('Writer lock busy or unavailable'))
    return
  }
  const check = () => {
    assertCurrent()
    if (!hold.stillHeld()) {
      throw new Error('Writer lock lost')
    }
  }
  try {
    for (const item of extensions) {
      try {
        check()
        const result = await linkCodexRolloutUnlessHeld(item.source.path, () =>
          isZstdTranscriptPath(item.target.path)
            ? addPlainHistory(item, check)
            : appendHistory(item, check)
        )
        if (result === 'held') {
          throw new Error('History cleanup in progress')
        }
      } catch (error) {
        assertCurrent()
        onFailure(error)
        if (!hold.stillHeld()) {
          break
        }
      }
    }
  } finally {
    await hold.release()
  }
}
