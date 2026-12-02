import { createReadStream } from 'node:fs'
import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import type { SpoolFile } from './provider-relay-spool-file'
import type { SpoolFileIndex } from './provider-relay-spool-file-index'
import type { HeldRecord } from './provider-relay-spool-memory'
import type { SpoolReaderSlot } from './provider-relay-spool-reader-slot'
import type { SpoolReplayOutcome } from './provider-relay-spool-replay'
import { parseSpoolRow } from './provider-relay-spool-row'

const REPLAY_READ_CHUNK_BYTES = 64 * 1024

type FlowFileReplay = {
  path: string
  after: number
  current: () => boolean
  deliver: (record: ProviderRelayRecord) => boolean | Promise<boolean>
  onCancel?: (cancel: () => void) => void
}

async function replaySpoolFileFlow(replay: FlowFileReplay): Promise<SpoolReplayOutcome> {
  const replayLine = (line: string): boolean | Promise<boolean> => {
    if (line.length === 0 || !replay.current()) {
      return replay.current()
    }
    const record = parseSpoolRow(line)
    if (!record || record.seq <= replay.after) {
      return true
    }
    return replay.deliver(record)
  }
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
  let parts: string[] = []
  let partial = ''
  try {
    for await (const chunk of stream) {
      if (!replay.current()) {
        return 'stale'
      }
      if (!chunk.includes('\n')) {
        parts.push(chunk)
        continue
      }
      const newline = chunk.indexOf('\n')
      const first = replayLine(partial + parts.join('') + chunk.slice(0, newline))
      if (typeof first === 'boolean' ? !first : !(await first)) {
        return 'stale'
      }
      parts = []
      const lines = chunk.slice(newline + 1).split('\n')
      partial = lines.pop() ?? ''
      for (const line of lines) {
        const next = replayLine(line)
        if (typeof next === 'boolean' ? !next : !(await next)) {
          return 'stale'
        }
      }
      if (!replay.current()) {
        return 'stale'
      }
    }
    return replay.current() ? 'done' : 'stale'
  } catch {
    return replay.current() ? 'failed' : 'stale'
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
    ...replay,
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
  const sentOwed = sent.filter((seq) => seq > owedAfter).length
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
  let { after } = stream
  let memory = stream.memory()
  let index = stream.head()
  let enteredLive = false
  while (stream.current()) {
    if (memory !== stream.memory()) {
      memory = stream.memory()
      const at = memory.findIndex((record) => record.seq > after)
      index = at === -1 ? memory.length : at
    }
    const head = stream.head()
    if (index < head) {
      index = head
    }
    if (index >= memory.length) {
      if (!enteredLive) {
        enteredLive = true
        stream.onLive()
      }
      stream.onCaughtUp(after)
      if (!stream.current()) {
        return
      }
      await stream.waitForMore()
      continue
    }
    const record = memory[index]
    if (record.seq <= after) {
      index++
      continue
    }
    if (!(await stream.waitForCredit(stream.costFor(record)))) {
      return
    }
    if (!stream.current()) {
      return
    }
    // Re-resolve if an ack compacted or advanced memory while awaiting credit; none was consumed.
    if (memory !== stream.memory() || index < stream.head()) {
      continue
    }
    const next = memory[index]
    if (!next || next.seq <= after) {
      index++
      continue
    }
    if (!(await stream.consumeAndSend(next))) {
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

export type SpoolFlowHooks = Pick<
  SpoolFlowDriver,
  'deliverFile' | 'costFor' | 'waitForCredit' | 'consumeAndSend' | 'onCaughtUp'
> & { isCurrent: () => boolean }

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
