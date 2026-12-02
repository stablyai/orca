import type {
  ProviderRelayAttachResult,
  ProviderRelayExit,
  ProviderRelayKeptLine,
  ProviderRelayRecord
} from '../protocol/daemon-provider-relay-protocol'
import type { ProviderRelayCut } from './provider-relay-cut'
import type { ProviderRelayIdleStop } from './provider-relay-idle-stop'
import type { ProviderRelayPendingRequests } from './provider-relay-pending-requests'
import {
  ProviderRelayAttachment,
  type ProviderRelayLineEvent,
  type ProviderRelayStream
} from './provider-relay-attachment'
import type { ProviderRelaySpool } from './provider-relay-spool'
import {
  RelayDeliveryWindow,
  relayRecordCreditBytes,
  type RelayFlowAttachOptions
} from './relay-delivery-window'

const RELAY_TAKEN_OVER = 'Relay attach superseded by a detach or another attach'

export type FlowPumpPreamble = {
  initializeResult: string | null
  kept: ProviderRelayRecord[]
  pending: ProviderRelayRecord[]
}

export type RelayAttachHost = {
  readonly relayId: string
  readonly spool: ProviderRelaySpool
  readonly pending: ProviderRelayPendingRequests
  readonly idleStop: ProviderRelayIdleStop
  readonly cut: ProviderRelayCut
  readonly options: {
    readonly managed: { stderrTail: () => string }
    readonly log?: (event: string, details?: Record<string, unknown>) => void
    readonly onSettled: () => void
  }
  getAttachment: () => ProviderRelayAttachment | null
  setAttachment: (attachment: ProviderRelayAttachment) => void
  state: () => {
    exitStatus: ProviderRelayExit | null
    exitAnnounced: boolean
    spoolPaused: boolean
  }
  askedSeq: () => number | null
  release: () => void
  detach: (clientId?: string) => Promise<void>
  sendExit: () => void
}

function buildAttachResult(
  host: RelayAttachHost,
  cursor: number,
  cut: ReturnType<ProviderRelayCut['report']>,
  replayThroughSeq: number,
  keptLines: ProviderRelayKeptLine[],
  pending: ProviderRelayRecord[],
  initializeResult: string | null
): ProviderRelayAttachResult {
  return {
    ...host.pending.kept.attachDetails(Math.max(cursor, host.spool.ackedSeq), keptLines),
    replayThroughSeq,
    pending: pending.map((record) => record.seq),
    maxClientRequestId: host.pending.maxClientRequestId,
    initializeResultSent: initializeResult !== null,
    stderrTail: host.options.managed.stderrTail(),
    exit: host.state().exitStatus,
    ...cut,
    ...host.idleStop.carriedWork()
  }
}

/** Runs either the flow-controlled credit pump attach or the legacy synchronous-replay attach. */
export async function executeProviderRelayAttach(
  host: RelayAttachHost,
  clientId: string,
  stream: ProviderRelayStream,
  fromSeq: number,
  flow?: RelayFlowAttachOptions
): Promise<ProviderRelayAttachResult> {
  if (stream.socket.destroyed) {
    throw new Error('Relay stream closed')
  }
  const safeFrom = Number.isFinite(fromSeq) && fromSeq >= 0 ? fromSeq : 0
  const cursor = Math.min(safeFrom, host.spool.nextSeq - 1)
  host.idleStop.disarm()
  const cut = host.cut.report(host.spool.truncatedThrough)
  host.options.log?.('relay-attached', { relayId: host.relayId, cursor, ...cut })
  host.release()
  host.spool.suspend()
  const onClose = (): void => void host.detach(clientId)
  const { initializeResult } = host.pending
  const { records: kept, lines: keptLines } = host.pending.kept.snapshot()
  const pending = host.pending.records()
  if (flow) {
    const window = new RelayDeliveryWindow(flow.attachmentId, flow.initialCreditBytes)
    const attachment = new ProviderRelayAttachment(clientId, stream, host.relayId, onClose, window)
    const generation = host.spool.beginFlowAttach()
    const replayThroughSeq = host.spool.nextSeq - 1
    host.setAttachment(attachment)
    attachment.whilePaused(host.state().spoolPaused, host.askedSeq)
    void runProviderRelayFlowPump({
      attachment,
      window,
      generation,
      fromSeq: cursor,
      preamble: { initializeResult, kept, pending },
      spool: host.spool,
      isCurrent: () => host.getAttachment() === attachment && attachment.active,
      isPending: (seq) => host.pending.records().some((record) => record.seq === seq),
      transformData: (record) => host.pending.answered.replayed(record),
      onCaughtUp: () => {
        if (
          host.getAttachment() === attachment &&
          attachment.active &&
          host.state().exitAnnounced
        ) {
          host.sendExit()
          host.options.onSettled()
        }
      }
    }).catch((error: unknown) => {
      host.options.log?.('relay-flow-pump-failed', {
        relayId: host.relayId,
        error: error instanceof Error ? error.message : String(error)
      })
      if (host.getAttachment() === attachment) {
        onClose()
      }
    })
    return buildAttachResult(
      host,
      cursor,
      cut,
      replayThroughSeq,
      keptLines,
      pending,
      initializeResult
    )
  }
  const attachment = new ProviderRelayAttachment(clientId, stream, host.relayId, onClose)
  host.setAttachment(attachment)
  const sent = await attachment.sendPreamble(initializeResult, kept, pending)
  if (!sent || host.getAttachment() !== attachment) {
    throw new Error(RELAY_TAKEN_OVER)
  }
  let replayThroughSeq: number
  try {
    replayThroughSeq = await host.spool.attach(cursor)
  } catch (error) {
    if (host.getAttachment() === attachment) {
      onClose()
    }
    throw error
  }
  if (host.getAttachment() !== attachment) {
    throw new Error(RELAY_TAKEN_OVER)
  }
  attachment.whilePaused(host.state().spoolPaused, host.askedSeq)
  if (host.state().exitAnnounced) {
    host.sendExit()
  }
  return buildAttachResult(
    host,
    cursor,
    cut,
    replayThroughSeq,
    keptLines,
    pending,
    initializeResult
  )
}

export type FlowPumpContext = {
  attachment: ProviderRelayAttachment
  window: RelayDeliveryWindow
  generation: number
  fromSeq: number
  preamble: FlowPumpPreamble
  spool: ProviderRelaySpool
  isCurrent: () => boolean
  isPending: (seq: number) => boolean
  transformData: (record: ProviderRelayRecord) => ProviderRelayRecord
  onCaughtUp: (deliveredSeq: number) => void
}

async function deliverPreamble(
  preamble: FlowPumpPreamble,
  deliver: (
    event: ProviderRelayLineEvent,
    record: ProviderRelayRecord,
    skipAfterWait?: (record: ProviderRelayRecord) => boolean
  ) => Promise<boolean>,
  isPending: (seq: number) => boolean
): Promise<boolean> {
  const { initializeResult, kept, pending } = preamble
  if (
    initializeResult !== null &&
    !(await deliver('relayInitialize', { seq: 0, line: initializeResult }))
  ) {
    return false
  }
  for (const record of kept) {
    if (!(await deliver('relayKept', record))) {
      return false
    }
  }
  for (const record of pending) {
    if (!(await deliver('relayPending', record, (item) => !isPending(item.seq)))) {
      return false
    }
  }
  return true
}

/**
 * Single credit-paced delivery loop for a flow-controlled attachment: sends credited preamble,
 * releases its snapshot before entering replay/live delivery, replays the detached spool file
 * without rescanning, then streams the memory tail and live output in seq order.
 */
export async function runProviderRelayFlowPump(ctx: FlowPumpContext): Promise<void> {
  const {
    attachment,
    window,
    generation,
    fromSeq,
    spool,
    isCurrent,
    isPending,
    transformData,
    onCaughtUp
  } = ctx

  const deliverCredited = async (
    event: ProviderRelayLineEvent,
    record: ProviderRelayRecord,
    skipAfterWait?: (record: ProviderRelayRecord) => boolean
  ): Promise<boolean> => {
    const cost = relayRecordCreditBytes(record.line)
    if (!(await window.waitFor(cost))) {
      return false
    }
    if (!isCurrent()) {
      return false
    }
    if (skipAfterWait?.(record)) {
      return true
    }
    if (!window.consume(cost)) {
      return false
    }
    const sent = await attachment.sendPieces(event, record.seq, record.line)
    if (sent && event === 'relayData') {
      attachment.recordDelivered(record.seq)
    }
    return sent && isCurrent()
  }

  const preambleOk = await deliverPreamble(ctx.preamble, deliverCredited, isPending)
  // Clear preamble references so delivered snapshots are GC-eligible while the attachment stays live.
  ctx.preamble.initializeResult = null
  ctx.preamble.kept = []
  ctx.preamble.pending = []
  if (!preambleOk) {
    return
  }

  const sendDataAfterWait = async (record: ProviderRelayRecord): Promise<boolean> => {
    if (!isCurrent()) {
      return false
    }
    const transformed = transformData(record)
    const actualCost = relayRecordCreditBytes(transformed.line)
    if (!window.consume(actualCost)) {
      return false
    }
    const sent = await attachment.sendPieces('relayData', transformed.seq, transformed.line)
    if (sent) {
      attachment.recordDelivered(transformed.seq)
    }
    return sent && isCurrent()
  }

  await spool.runFlowDelivery(generation, fromSeq, {
    isCurrent,
    deliverFile: async (record) => {
      const initialCost = relayRecordCreditBytes(transformData(record).line)
      if (!(await window.waitFor(initialCost))) {
        return false
      }
      return sendDataAfterWait(record)
    },
    costFor: (record) => relayRecordCreditBytes(transformData(record).line),
    waitForCredit: (cost) => window.waitFor(cost),
    consumeAndSend: sendDataAfterWait,
    onCaughtUp
  })
}
