import { randomUUID } from 'node:crypto'
import { createWriteStream, type BigIntStats } from 'node:fs'
import { lstat, open, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createZstdCompress } from 'node:zlib'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { sameFile, lstatIfPresent } from '../bridges/codex-legacy-session-copy-name-ops'
import { rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import { removeStagedCopy, stageRolloutCopy } from '../rollouts/codex-rollout-staged-copy'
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

async function* bytes({ path, stats }: Snapshot, check: Check): AsyncGenerator<Buffer> {
  const file = await open(path, 'r')
  try {
    if (!unchanged(stats, await file.stat({ bigint: true }))) {
      throw new Error('History changed before comparison')
    }
    let remaining = Number(stats.size)
    while (remaining > 0) {
      check()
      const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, remaining))
      const { bytesRead } = await file.read(buffer)
      check()
      if (!bytesRead) {
        throw new Error('History truncated during comparison')
      }
      remaining -= bytesRead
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
  let last: number | undefined
  try {
    for await (const chunk of decoded(target, check)) {
      last = chunk.at(-1)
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
    if (last !== 10) {
      return end === undefined && (await incoming.next()).done ? 'equal' : 'keep'
    }
    // Finish decoding before publishing, including the final frame and line.
    for await (const chunk of incoming) {
      end = chunk.at(-1)
    }
    return end === undefined ? 'equal' : end === 10 ? 'extend' : 'keep'
  } finally {
    await incoming.return(undefined)
  }
}

async function publish(
  source: Snapshot,
  target: Snapshot,
  check: Check,
  checkNamed?: () => Promise<void>
): Promise<void> {
  const temp = join(dirname(target.path), `.orca-replace-${randomUUID()}.tmp`)
  check()
  try {
    if (isZstdTranscriptPath(source.path) === isZstdTranscriptPath(target.path)) {
      await stageRolloutCopy(source.stats, source.path, temp, checkNamed)
    } else {
      if (checkNamed) {
        await checkNamed()
      }
      const output = createWriteStream(temp, { flags: 'wx', mode: 0o600 })
      const data = decoded(source, check)
      await (isZstdTranscriptPath(target.path)
        ? pipeline(data, createZstdCompress(), output)
        : pipeline(data, output))
    }
    const [a, b, twin] = await Promise.all([
      snapshot(source.path),
      snapshot(target.path),
      lstatIfPresent(rolloutTwinPath(target.path))
    ])
    if (twin || !unchanged(source.stats, a.stats) || !unchanged(target.stats, b.stats)) {
      throw new Error('History changed during transfer')
    }
    if (checkNamed) {
      await checkNamed()
    }
    check()
    await rename(temp, target.path)
  } finally {
    await removeStagedCopy(temp)
  }
}

export async function extendCodexRollout(
  sourcePath: string,
  targetPath: string,
  home: string,
  threadId: string,
  assertCurrent: Check,
  checkNamed?: () => Promise<void>
): Promise<void> {
  const [source, target] = await Promise.all([snapshot(sourcePath), snapshot(targetPath)])
  if (sameFile(source.stats, target.stats)) {
    return
  }
  if (checkNamed) {
    await checkNamed()
  }
  assertCurrent()
  const locks = join(home, WRITER_LOCKS)
  const ids = [threadId.toLowerCase()]
  const hold = await startCodexThreadLockProbe([locks], true, ids, undefined, ids)
  if (hold?.answer !== 'ready') {
    throw new Error('Writer lock busy or unavailable')
  }
  try {
    const check = () => {
      assertCurrent()
      if (!hold.stillHeld()) {
        throw new Error('Writer lock lost')
      }
    }
    const verify =
      checkNamed &&
      (async () => {
        await checkNamed()
        check()
      })
    if (verify) {
      await verify()
    }
    check()
    const comparison = await compareRollouts(source, target, check)
    if (verify) {
      await verify()
    }
    if (comparison === 'equal') {
      return
    }
    if (comparison === 'keep') {
      throw new Error('No complete history extension')
    }
    if (
      (await linkCodexRolloutUnlessHeld(sourcePath, () =>
        publish(source, target, check, verify)
      )) === 'held'
    ) {
      throw new Error('History cleanup in progress')
    }
  } finally {
    await hold.release()
  }
}
