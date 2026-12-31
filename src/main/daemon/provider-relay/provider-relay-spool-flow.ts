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
import type { SpoolReplayOutcome } from './provider-relay-spool-replay'
import { parseSpoolRowSlice } from './provider-relay-spool-row'

const REPLAY_READ_CHUNK_BYTES = 64 * 1024

type FlowFileReplay = {
  path: string
  after: number
  current: () => boolean
  deliver: (record: ProviderRelayRecord) => boolean | Promise<boolean>
  onCancel?: (cancel: () => void) => void
}

async function replaySpoolFileFlow(replay: FlowFileReplay): Promise<SpoolReplayOutcome> {
  const { after, current, deliver } = replay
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
  const parts: string[] = []
  let partial = ''
  try {
    for await (const rawChunk of stream) {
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
      if (parts.length > 0 || partial.length > 0) {
        const prefix = parts.length > 0 ? partial + parts.join('') : partial
        parts.length = 0
        partial = ''
        const joined = firstNewline > 0 ? prefix + chunk.slice(0, firstNewline) : prefix
        if (joined.length > 0) {
          const record = parseSpoolRowSlice(joined, 0, joined.length, after)
          if (record !== null) {
            const delivered = deliver(record)
            if (typeof delivered === 'boolean' ? !delivered : !(await delivered)) {
              return 'stale'
            }
          }
        }
      } else if (firstNewline > 0) {
        const record = parseSpoolRowSlice(chunk, 0, firstNewline, after)
        if (record !== null) {
          const delivered = deliver(record)
          if (typeof delivered === 'boolean' ? !delivered : !(await delivered)) {
            return 'stale'
          }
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
            const delivered = deliver(record)
            if (typeof delivered === 'boolean' ? !delivered : !(await delivered)) {
              return 'stale'
            }
          }
        }
        start = newline + 1
      }
      if (!current()) {
        return 'stale'
      }
    }
    return current() ? 'done' : 'stale'
  } catch {
    return current() ? 'failed' : 'stale'
  } finally {
    if (!isClosed && !stream.closed) {
      const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()))
      stream.destroy()
      await closed
    }
  }
}

async function replaySpoolFileRecordsFlow(
  replay: FlowFileReplay & { index: Pick<SpoolFileIndex, 'has' | 'countAfter' | 'ackedThrough'> }
): Promise<{ outcome: 'done' | 'stale' | 'lost'; highest: number }> {
  let highest = replay.after
  const sent: number[] = []
  const outcome = await replaySpoolFileFlow({
    path: replay.path,
    after: replay.after,
    current: replay.current,
    onCancel: replay.onCancel,
    deliver: (record) => {
      if (record.seq <= highest || !replay.index.has(record.seq)) {
        return true
      }
      const res = replay.deliver(record)
      if (typeof res === 'boolean') {
        if (!res) {
          return false
        }
        highest = record.seq
        sent.push(record.seq)
        return true
      }
      return res.then((ok) => {
        if (!ok) {
          return false
        }
        highest = record.seq
        sent.push(record.seq)
        return true
      })
    }
  })
  if (outcome === 'stale') {
    return { outcome, highest }
  }
  const owedAfter = Math.max(replay.after, replay.index.ackedThrough)
  const sentOwed = countSortedSeqsAfter(sent, owedAfter)
  return { outcome: sentOwed < replay.index.countAfter(owedAfter) ? 'lost' : 'done', highest }
}

async function waitAndReplaySpoolFileFlow(driver: SpoolFlowDriver): Promise<number | null> {
  let cancelStep = (): void => {}
  const superseded = new Promise<void>((resolve) => {
    driver.setCancel(() => {
      cancelStep()
      resolve()
    })
  })
  if (driver.file.index.lastSeq > Math.max(driver.fromSeq, driver.acked())) {
    const wait = driver.file.waitForWrites()
    cancelStep = wait.cancel
    await wait.done
    while (
      driver.reader.reading &&
      driver.current() &&
      driver.file.index.lastSeq > Math.max(driver.fromSeq, driver.acked())
    ) {
      const waiting = driver.reader.waitForReader()
      cancelStep = waiting.cancel
      await waiting.done
    }
    if (!driver.current()) {
      return null
    }
  }
  const after = Math.max(driver.fromSeq, driver.acked())
  const fileLast = driver.file.index.lastSeq
  const file: Awaited<ReturnType<typeof replaySpoolFileRecordsFlow>> =
    fileLast > after
      ? await driver.reader.track(
          replaySpoolFileRecordsFlow({
            path: driver.path,
            after,
            index: driver.file.index,
            current: driver.current,
            deliver: driver.deliverFile,
            onCancel: (cancel) => {
              cancelStep = cancel
            }
          }),
          superseded,
          { outcome: 'stale', highest: after }
        )
      : { outcome: 'done', highest: after }
  if (file.outcome === 'lost' && driver.current()) {
    driver.onLost(fileLast)
  } else if (file.outcome !== 'done' || !driver.current()) {
    return null
  }
  return file.highest
}

export type FlowMemoryStream = {
  memory: () => readonly HeldRecord[]
  head: () => number
  after: number
  current: () => boolean
  costFor: (record: HeldRecord) => number
  waitForCredit: (cost: number) => Promise<boolean>
  consumeAndSend: (record: HeldRecord) => Promise<boolean>
  waitForMore: () => Promise<void>
  onLive: () => void
  onCaughtUp: (deliveredSeq: number) => void
}

/** Streams memory tail and live records through flow credit until invalidated. */
export async function streamMemoryTail(stream: FlowMemoryStream): Promise<void> {
  const {
    memory: readMemory,
    head: readHead,
    current,
    costFor,
    waitForCredit,
    consumeAndSend,
    waitForMore,
    onLive,
    onCaughtUp
  } = stream
  let { after } = stream
  let memory = readMemory()
  let index = readHead()
  let enteredLive = false
  while (current()) {
    const currentMemory = readMemory()
    if (memory !== currentMemory) {
      memory = currentMemory
      index = findFirstSeqAfter(memory, after, readHead())
    }
    const head = readHead()
    if (index < head) {
      index = head
    }
    if (index >= memory.length) {
      const wait = waitForMore()
      if (!enteredLive) {
        enteredLive = true
        onLive()
      }
      onCaughtUp(after)
      if (!current()) {
        return
      }
      await wait
      continue
    }
    const record = memory[index]
    if (record.seq <= after) {
      index++
      continue
    }
    if (!(await waitForCredit(costFor(record)))) {
      return
    }
    if (!current()) {
      return
    }
    // Re-resolve if an ack compacted or advanced memory while awaiting credit; none was consumed.
    if (memory !== readMemory() || index < readHead()) {
      continue
    }
    const next = memory[index]
    if (!next || next.seq <= after) {
      index++
      continue
    }
    if (!(await consumeAndSend(next))) {
      return
    }
    after = next.seq
    index++
  }
}

export type SpoolFlowDriver = {
  path: string
  fromSeq: number
  acked: () => number
  file: Pick<SpoolFile, 'index' | 'waitForWrites'>
  memory: { readonly records: readonly HeldRecord[]; readonly head: number }
  reader: SpoolReaderSlot
  current: () => boolean
  setCancel: (cancel: () => void) => void
  setWake: (wake: () => void) => void
  onLost: (fileLast: number) => void
  onLive: () => void
  deliverFile: (record: ProviderRelayRecord) => Promise<boolean>
  costFor: (record: HeldRecord) => number
  waitForCredit: (cost: number) => Promise<boolean>
  consumeAndSend: (record: HeldRecord) => Promise<boolean>
  onCaughtUp: (deliveredSeq: number) => void
}

/** Replays the spool file and then streams memory tail and live records through flow credit. */
export async function runSpoolFlowDelivery(driver: SpoolFlowDriver): Promise<void> {
  const fileAfter = await waitAndReplaySpoolFileFlow(driver)
  if (fileAfter === null || !driver.current()) {
    return
  }
  await streamMemoryTail({
    memory: () => driver.memory.records,
    head: () => driver.memory.head,
    after: fileAfter,
    current: driver.current,
    costFor: driver.costFor,
    waitForCredit: driver.waitForCredit,
    consumeAndSend: driver.consumeAndSend,
    waitForMore: () =>
      driver.current()
        ? new Promise<void>((resolve) => driver.setWake(resolve))
        : Promise.resolve(),
    onLive: driver.onLive,
    onCaughtUp: driver.onCaughtUp
  })
}
