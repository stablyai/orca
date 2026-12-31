import { createReadStream } from 'node:fs'
import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import type { SpoolFile } from './provider-relay-spool-file'
import type { SpoolFileIndex } from './provider-relay-spool-file-index'
import {
  countSortedSeqsAfter,
  findFirstSeqAfter,
  type HeldRecord
} from './provider-relay-spool-memory'
import type { SpoolReaderSlot } from './provider-relay-spool-reader-slot'
import { parseSpoolRowSlice } from './provider-relay-spool-row'

const REPLAY_READ_CHUNK_BYTES = 64 * 1024

type SpoolReplay = {
  path: string
  after: number
  /** False once the attach this replay serves was superseded or the spool disposed. */
  current: () => boolean
  deliver: (record: ProviderRelayRecord) => void
  drained?: () => Promise<void>
}

/** 'stale' means the attach was superseded; 'failed' means the file could not be read through. */
export type SpoolReplayOutcome = 'done' | 'stale' | 'failed'

/** Streams a detached spool in chunks, yielding to the client's drain. */
export async function replaySpoolFile(replay: SpoolReplay): Promise<SpoolReplayOutcome> {
  const { after, current, deliver, drained } = replay
  // utf8 decoding keeps a character split across chunks whole.
  const stream = createReadStream(replay.path, {
    encoding: 'utf8',
    highWaterMark: REPLAY_READ_CHUNK_BYTES
  })
  // A record longer than a chunk collects its parts and is joined once, not re-scanned per chunk.
  const parts: string[] = []
  let partial = ''
  try {
    for await (const rawChunk of stream) {
      // Checked per chunk, so a reader superseded while stalled stops at once rather than at a newline.
      if (!current()) {
        return 'stale'
      }
      const chunk = typeof rawChunk === 'string' ? rawChunk : String(rawChunk)
      const chunkLen = chunk.length
      const firstNewline = chunk.indexOf('\n')
      if (firstNewline === -1) {
        parts.push(chunk)
        continue
      }
      // The record that ends here is joined alone; it was written, so it fits in one string.
      if (parts.length > 0 || partial.length > 0) {
        const prefix = parts.length > 0 ? partial + parts.join('') : partial
        parts.length = 0
        partial = ''
        const joined = firstNewline > 0 ? prefix + chunk.slice(0, firstNewline) : prefix
        if (joined.length > 0) {
          const record = parseSpoolRowSlice(joined, 0, joined.length, after)
          if (record !== null) {
            deliver(record)
          }
        }
      } else if (firstNewline > 0) {
        const record = parseSpoolRowSlice(chunk, 0, firstNewline, after)
        if (record !== null) {
          deliver(record)
        }
      }

      let start = firstNewline + 1
      while (start < chunkLen) {
        const newline = chunk.indexOf('\n', start)
        if (newline === -1) {
          partial = chunk.slice(start)
          break
        }
        if (!current()) {
          return 'stale'
        }
        if (newline > start) {
          const record = parseSpoolRowSlice(chunk, start, newline, after)
          if (record !== null) {
            deliver(record)
          }
        }
        start = newline + 1
      }
      // A stale reader never waits on the replacement client's socket.
      if (!current()) {
        return 'stale'
      }
      await drained?.()
      if (!current()) {
        return 'stale'
      }
    }
    // A last row without its newline was torn by a failed write, so it is never sent.
    return current() ? 'done' : 'stale'
  } catch {
    return current() ? 'failed' : 'stale'
  } finally {
    // Settles only once the fd is closed, so the next reader never opens beside this one.
    if (!stream.closed) {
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
    path: replay.path,
    after: replay.after,
    current: replay.current,
    drained: replay.drained,
    deliver: (record) => {
      // Only rising seqs the index still lists are sent, so a duplicate or stray row can't stand in for a missing one.
      if (record.seq <= highest || !replay.index.has(record.seq)) {
        return
      }
      highest = record.seq
      sent.push(record.seq)
      replay.deliver(record)
    }
  })
  if (outcome === 'stale') {
    return { outcome, highest }
  }
  // Judged once the replay ends, against what is still unacked, so an ack meanwhile is never a loss.
  const owedAfter = Math.max(replay.after, replay.index.ackedThrough)
  const sentOwed = countSortedSeqsAfter(sent, owedAfter)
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
  const { memory: readMemory, current, deliver, drained, caughtUp } = replay
  let { after } = replay
  let memory = readMemory()
  let index = replay.head
  while (true) {
    // Checked before the bounds test: a compaction during the wait shortens the array.
    const currentMemory = readMemory()
    if (memory !== currentMemory) {
      memory = currentMemory
      index = findFirstSeqAfter(memory, after)
    }
    if (index >= memory.length) {
      caughtUp()
      return after
    }
    const record = memory[index++]
    if (record.seq <= after) {
      continue
    }
    deliver(record)
    after = record.seq
    if (!current()) {
      return null
    }
    await drained?.()
    if (!current()) {
      return null
    }
  }
}

/** Replays a legacy attach (spool file then memory tail) using origin/main wait/replay semantics. */
export async function runSpoolLegacyAttach(replay: {
  path: string
  fromSeq: number
  acked: () => number
  nextSeq: () => number
  file: Pick<SpoolFile, 'index' | 'waitForWrites'>
  memory: { readonly records: readonly HeldRecord[]; readonly head: number }
  reader: SpoolReaderSlot
  current: () => boolean
  setCancel: (cancel: () => void) => void
  deliver: (record: ProviderRelayRecord) => void
  drained?: () => Promise<void>
  onLost: (fileLast: number) => void
  onCaughtUp: () => void
}): Promise<number> {
  let cancelStep = (): void => {}
  const superseded = new Promise<void>((resolve) => {
    replay.setCancel(() => {
      cancelStep()
      resolve()
    })
  })
  // Writes are waited for only when the file holds records this replay reads.
  if (replay.file.index.lastSeq > Math.max(replay.fromSeq, replay.acked())) {
    const wait = replay.file.waitForWrites()
    cancelStep = wait.cancel
    await wait.done
    // A stale reader stalled on the disk is waited out rather than joined by another.
    while (
      replay.reader.reading &&
      replay.current() &&
      replay.file.index.lastSeq > Math.max(replay.fromSeq, replay.acked())
    ) {
      const waiting = replay.reader.waitForReader()
      cancelStep = waiting.cancel
      await waiting.done
    }
    // A superseded attach reads nothing, so a stalled write can't make each one reread the file.
    if (!replay.current()) {
      return replay.nextSeq() - 1
    }
  }
  let after = Math.max(replay.fromSeq, replay.acked())
  // The highest seq the file should hold whole; a write that failed partway was taken out of it.
  const fileLast = replay.file.index.lastSeq
  const file: Awaited<ReturnType<typeof replaySpoolFileRecords>> =
    fileLast > after
      ? // A read stalled on the disk sends nothing more once superseded, and the call returns.
        await replay.reader.track(
          replaySpoolFileRecords({
            path: replay.path,
            after,
            index: replay.file.index,
            current: replay.current,
            deliver: replay.deliver,
            drained: replay.drained
          }),
          superseded,
          { outcome: 'stale', highest: after }
        )
      : { outcome: 'done', highest: after }
  if (file.outcome === 'lost' && replay.current()) {
    replay.onLost(fileLast)
  } else if (file.outcome !== 'done' || !replay.current()) {
    return replay.nextSeq() - 1
  }
  after = file.highest
  const tail = await replayMemoryTail({
    memory: () => replay.memory.records,
    head: replay.memory.head,
    after,
    current: replay.current,
    deliver: replay.deliver,
    drained: replay.drained,
    caughtUp: replay.onCaughtUp
  })
  return tail === null ? replay.nextSeq() - 1 : Math.min(tail, replay.nextSeq() - 1)
}
