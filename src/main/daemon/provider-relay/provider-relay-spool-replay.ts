import { createReadStream } from 'node:fs'
import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import type { SpoolFile } from './provider-relay-spool-file'
import type { SpoolFileIndex } from './provider-relay-spool-file-index'
import type { HeldRecord } from './provider-relay-spool-memory'
import type { SpoolReaderSlot } from './provider-relay-spool-reader-slot'
import { parseSpoolRow } from './provider-relay-spool-row'

const REPLAY_READ_CHUNK_BYTES = 64 * 1024

type SpoolReplay = {
  path: string
  after: number
  /** False once the attach this replay serves was superseded or the spool disposed. */
  current: () => boolean
  /** Returning false (sync or async) stops the iterator cleanly as stale. */
  deliver: (record: ProviderRelayRecord) => unknown
  drained?: () => Promise<void>
  /** Registers a cancellation hook that destroys the open ReadStream immediately. */
  onCancel?: (cancel: () => void) => void
}

/** 'stale' means the attach was superseded; 'failed' means the file could not be read through. */
export type SpoolReplayOutcome = 'done' | 'stale' | 'failed'

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

/** Streams a detached spool in chunks, yielding to the client's drain and per-record flow credit. */
export async function replaySpoolFile(replay: SpoolReplay): Promise<SpoolReplayOutcome> {
  const replayLine = (line: string): boolean | Promise<boolean> => {
    // A superseded attach sends nothing more, not even rows already read.
    if (line.length === 0 || !replay.current()) {
      return replay.current()
    }
    const record = parseSpoolRow(line)
    if (!record || record.seq <= replay.after) {
      return true
    }
    const result = replay.deliver(record)
    return isPromiseLike(result)
      ? Promise.resolve(result).then((ok) => ok !== false)
      : result !== false
  }
  // utf8 decoding keeps a character split across chunks whole.
  const stream = createReadStream(replay.path, {
    encoding: 'utf8',
    highWaterMark: REPLAY_READ_CHUNK_BYTES
  })
  let isClosed = false
  stream.once('close', () => {
    isClosed = true
  })
  replay.onCancel?.(() => {
    if (!stream.destroyed) {
      stream.destroy()
    }
  })
  // A record longer than a chunk collects its parts and is joined once, not re-scanned per chunk.
  let parts: string[] = []
  let partial = ''
  try {
    for await (const chunk of stream) {
      // Checked per chunk, so a reader superseded while stalled stops at once rather than at a newline.
      if (!replay.current()) {
        return 'stale'
      }
      if (!chunk.includes('\n')) {
        parts.push(chunk)
        continue
      }
      // The record that ends here is joined alone; it was written, so it fits in one string.
      const newline = chunk.indexOf('\n')
      const first = replayLine(partial + parts.join('') + chunk.slice(0, newline))
      if (isPromiseLike(first) ? !(await first) : !first) {
        return 'stale'
      }
      parts = []
      const lines = chunk.slice(newline + 1).split('\n')
      partial = lines.pop() ?? ''
      for (const line of lines) {
        const next = replayLine(line)
        if (isPromiseLike(next) ? !(await next) : !next) {
          return 'stale'
        }
      }
      // A stale reader never waits on the replacement client's socket.
      if (!replay.current()) {
        return 'stale'
      }
      await replay.drained?.()
      if (!replay.current()) {
        return 'stale'
      }
    }
    // A last row without its newline was torn by a failed write, so it is never sent.
    return replay.current() ? 'done' : 'stale'
  } catch {
    return replay.current() ? 'failed' : 'stale'
  } finally {
    // Settles only once the fd is closed, so the next reader never opens beside this one.
    if (!isClosed && !stream.closed) {
      const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()))
      stream.destroy()
      await closed
    }
  }
}

type SpoolFileReplay = SpoolReplay & {
  /**
   * What the file must hold whole, read live, since acks remove entries as they land. Rows a
   * failed append left behind are not indexed; their memory copies are sent instead.
   */
  index: Pick<SpoolFileIndex, 'has' | 'countAfter' | 'ackedThrough'>
}

/**
 * Replays the file part of a spool; `highest` is the last seq sent, so a memory copy is not sent
 * again. 'lost' means a record the client still needs was not sent: the file was unreadable, cut
 * short or corrupt there.
 */
export async function replaySpoolFileRecords(
  replay: SpoolFileReplay
): Promise<{ outcome: 'done' | 'stale' | 'lost'; highest: number }> {
  let highest = replay.after
  const sent: number[] = []
  const outcome = await replaySpoolFile({
    ...replay,
    deliver: (record) => {
      // Only rising seqs the index still lists are sent, so a duplicate or stray row can't stand in for a missing one.
      if (record.seq <= highest || !replay.index.has(record.seq)) {
        return true
      }
      const res = replay.deliver(record)
      if (isPromiseLike(res)) {
        return Promise.resolve(res).then((ok) => {
          if (ok === false) {
            return false
          }
          highest = record.seq
          sent.push(record.seq)
          return true
        })
      }
      if (res === false) {
        return false
      }
      highest = record.seq
      sent.push(record.seq)
      return true
    }
  })
  if (outcome === 'stale') {
    return { outcome, highest }
  }
  // Judged once the replay ends, against what is still unacked, so an ack meanwhile is never a loss.
  const owedAfter = Math.max(replay.after, replay.index.ackedThrough)
  const sentOwed = sent.filter((seq) => seq > owedAfter).length
  return { outcome: sentOwed < replay.index.countAfter(owedAfter) ? 'lost' : 'done', highest }
}

type MemoryTailReplay = {
  /** Read live: an ack may compact memory into a new array while a drain wait is pending. */
  memory: () => readonly ProviderRelayRecord[]
  head: number
  after: number
  current: () => boolean
  deliver: (record: ProviderRelayRecord) => void
  drained?: () => Promise<void>
  /** Runs synchronously with the check that found nothing left, before the promise settles. */
  caughtUp: () => void
}

/** Sends memory records after `after`, waiting for the socket after each; null once superseded. */
export async function replayMemoryTail(replay: MemoryTailReplay): Promise<number | null> {
  let { after } = replay
  let memory = replay.memory()
  let index = replay.head
  while (true) {
    // Checked before the bounds test: a compaction during the wait shortens the array.
    if (memory !== replay.memory()) {
      memory = replay.memory()
      const at = memory.findIndex((record) => record.seq > after)
      index = at === -1 ? memory.length : at
    }
    if (index >= memory.length) {
      replay.caughtUp()
      return after
    }
    const record = memory[index++]
    if (record.seq <= after) {
      continue
    }
    replay.deliver(record)
    after = record.seq
    if (!replay.current()) {
      return null
    }
    await replay.drained?.()
    if (!replay.current()) {
      return null
    }
  }
}

export type SpoolFileWaitReplay = {
  path: string
  fromSeq: number
  acked: () => number
  file: Pick<SpoolFile, 'index' | 'waitForWrites'>
  reader: SpoolReaderSlot
  current: () => boolean
  setCancel: (cancel: (() => void) | null) => void
  deliver: (record: ProviderRelayRecord) => unknown
  drained?: () => Promise<void>
  onLost: (fileLast: number) => void
}

/** Waits for pending writes and any prior reader, then replays the spool file once. */
export async function waitAndReplaySpoolFile(replay: SpoolFileWaitReplay): Promise<number | null> {
  let cancelStep = (): void => {}
  const superseded = new Promise<void>((resolve) => {
    replay.setCancel(() => {
      cancelStep()
      resolve()
    })
  })
  try {
    if (replay.file.index.lastSeq > Math.max(replay.fromSeq, replay.acked())) {
      const wait = replay.file.waitForWrites()
      cancelStep = wait.cancel
      await wait.done
      while (
        replay.reader.reading &&
        replay.current() &&
        replay.file.index.lastSeq > Math.max(replay.fromSeq, replay.acked())
      ) {
        const waiting = replay.reader.waitForReader()
        cancelStep = waiting.cancel
        await waiting.done
      }
      if (!replay.current()) {
        return null
      }
    }
    const after = Math.max(replay.fromSeq, replay.acked())
    const fileLast = replay.file.index.lastSeq
    const file: Awaited<ReturnType<typeof replaySpoolFileRecords>> =
      fileLast > after
        ? await Promise.race([
            replay.reader.track(
              replaySpoolFileRecords({
                path: replay.path,
                after,
                index: replay.file.index,
                current: replay.current,
                deliver: replay.deliver,
                drained: replay.drained,
                onCancel: (cancel) => {
                  cancelStep = cancel
                }
              })
            ),
            superseded.then(() => ({ outcome: 'stale' as const, highest: after }))
          ])
        : { outcome: 'done', highest: after }
    if (file.outcome === 'lost' && replay.current()) {
      replay.onLost(fileLast)
    } else if (file.outcome !== 'done' || !replay.current()) {
      return null
    }
    return file.highest
  } finally {
    cancelStep = () => {}
    replay.setCancel(null)
  }
}

/** Replays a legacy attach (spool file then memory tail) and returns the last replayed seq. */
export async function runSpoolLegacyAttach(replay: {
  path: string
  fromSeq: number
  acked: () => number
  nextSeq: () => number
  file: Pick<SpoolFile, 'index' | 'waitForWrites'>
  memory: { readonly records: readonly HeldRecord[]; readonly head: number }
  reader: SpoolReaderSlot
  current: () => boolean
  setCancel: (cancel: (() => void) | null) => void
  deliver: (record: ProviderRelayRecord) => void
  drained?: () => Promise<void>
  onLost: (fileLast: number) => void
  onCaughtUp: () => void
}): Promise<number> {
  const fileAfter = await waitAndReplaySpoolFile(replay)
  if (fileAfter === null || !replay.current()) {
    return replay.nextSeq() - 1
  }
  const tail = await replayMemoryTail({
    memory: () => replay.memory.records,
    head: replay.memory.head,
    after: fileAfter,
    current: replay.current,
    deliver: replay.deliver,
    drained: replay.drained,
    caughtUp: replay.onCaughtUp
  })
  return tail === null ? replay.nextSeq() - 1 : Math.min(tail, replay.nextSeq() - 1)
}
