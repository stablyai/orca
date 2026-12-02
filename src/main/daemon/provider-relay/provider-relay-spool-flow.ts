import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import type { SpoolFile } from './provider-relay-spool-file'
import type { HeldRecord } from './provider-relay-spool-memory'
import type { SpoolReaderSlot } from './provider-relay-spool-reader-slot'
import { waitAndReplaySpoolFile } from './provider-relay-spool-replay'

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
      // Drop reference to the memory array while idle so ack compaction can GC acknowledged records.
      memory = []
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
  setCancel: (cancel: (() => void) | null) => void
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
  const fileAfter = await waitAndReplaySpoolFile({
    path: driver.path,
    fromSeq: driver.fromSeq,
    acked: driver.acked,
    file: driver.file,
    reader: driver.reader,
    current: driver.current,
    setCancel: driver.setCancel,
    deliver: driver.deliverFile,
    onLost: driver.onLost
  })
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
