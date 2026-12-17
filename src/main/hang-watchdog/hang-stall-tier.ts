import {
  hangObservationUnresponsiveMs,
  isHangTierObservation,
  type CompletedHangContext,
  type HangMachineSnapshot,
  type HangObservation,
  type HangPowerReceipt,
  type HangSnapshot
} from './hang-observation-schema'
import { parsePowerReceipt } from './hang-observations'
import { heartbeatStallContext } from './hang-blocking-call'
import { sleepAssociation, type SleepPeriod } from './hang-sleep-association'
import type {
  HangWatchdogToMainMessage,
  MainToHangWatchdogWorkerMessage
} from './hang-watchdog-worker-protocol'

export const HANG_FAST_TICK_WINDOW_MS = 60_000
export const HANG_SLOW_TICK_INTERVAL_MS = 30_000

export type ObserveOptions = {
  tier?: HangObservation['tier']
  /** Heartbeats already resumed; no resolution snapshot, since detection is the recovery. */
  recovered?: boolean
}

/** While in hang tier, stamp every tick for the first 60 s and at most once per 30 s afterwards. */
export function shouldStampHangTick(
  now: number,
  hangStartedAt: number,
  lastWrittenAt: number
): boolean {
  if (now <= lastWrittenAt) {
    return false
  }
  if (now - hangStartedAt < HANG_FAST_TICK_WINDOW_MS) {
    return true
  }
  return now - lastWrittenAt >= HANG_SLOW_TICK_INTERVAL_MS
}

export function buildHangObservationRecord(params: {
  id: string
  kind: HangObservation['kind']
  now: number
  parentPid: number
  durationMs: number
  snapshot: HangSnapshot
  powerEvents: HangPowerReceipt[]
  initialSleepAssociated: boolean
  appVersion?: string
  options: ObserveOptions
}): HangObservation {
  const { kind, now, options } = params
  return {
    id: params.id,
    kind,
    detectedAt: now,
    parentPid: params.parentPid,
    durationMs: params.durationMs,
    selfRecovered: false,
    snapshot: params.snapshot,
    resolution: null,
    machine: null,
    completedSpans: null,
    powerEvents: params.powerEvents,
    initialSleepAssociated: params.initialSleepAssociated,
    ...(params.appVersion ? { appVersion: params.appVersion } : {}),
    ...(kind === 'heartbeat-stall' ? heartbeatStallContext(now, !options.recovered) : {}),
    ...(options.tier ? { tier: options.tier } : {}),
    ...(options.recovered ? { selfRecovered: true } : {})
  }
}

/** Past the hang timeout an episode is a hang however it was observed; the loop's `>` can let one recover as a stall. */
export function tierForSilence(unresponsiveMs: number, timeoutMs: number): 'stall' | 'hang' {
  return unresponsiveMs > timeoutMs ? 'hang' : 'stall'
}

/** Tier from the duration that will be reported, so the two agree; a 'stall' never demotes an escalated hang. */
export function recoveredTier(
  stall: HangObservation | undefined,
  resolution: HangObservation['resolution'],
  unresponsiveMs: number,
  timeoutMs: number
): 'stall' | 'hang' {
  return tierForSilence(
    stall ? hangObservationUnresponsiveMs({ ...stall, resolution }) : unresponsiveMs,
    timeoutMs
  )
}

/** escalatedAt keeps the loop-measured silence even when the stall's detectedAt was stamped late. */
export function escalationFields(
  stall: HangObservation,
  unresponsiveMs: number
): Pick<HangObservation, 'tier' | 'escalatedAt'> {
  return {
    tier: 'hang',
    escalatedAt: stall.detectedAt + Math.max(0, unresponsiveMs - stall.durationMs)
  }
}

/** A suspend inside the silence means the machine slept, not that main stalled. */
export function suspendedSince(power: readonly HangPowerReceipt[], startedAt: number): boolean {
  return power.some((item) => item.event === 'suspend' && item.observedAt >= startedAt)
}

export function stallRecoveredMessage(
  record: HangObservation | undefined,
  unresponsiveMs: number,
  endedAt: number
): HangWatchdogToMainMessage {
  return {
    type: 'stall-recovered',
    tier: record && isHangTierObservation(record) ? 'hang' : 'stall',
    unresponsiveMs,
    endedAt,
    ...(record?.blockingCall ? { blockingCall: record.blockingCall.call } : {})
  }
}

export type WatchdogEnrichDeps = {
  collectMachineSnapshot?: (signal: AbortSignal) => Promise<HangMachineSnapshot>
  readCompletedContext?: (tracePath: string | undefined) => Promise<CompletedHangContext[] | null>
}

export function createHangObservationEnricher(options: {
  workerEntry: string
  tracePath: string | undefined
  isStopped: () => boolean
  hasRecord: (id: string) => boolean
  update: (id: string, change: Partial<HangObservation>) => void
  deps?: WatchdogEnrichDeps
}): { enrich: (record: HangObservation) => void; abort: () => void } {
  let collector: AbortController | null = null
  const collectMachine =
    options.deps?.collectMachineSnapshot ??
    (async (signal: AbortSignal) => {
      const { collectHangMachineSnapshot, readMacPressure } =
        await import('./hang-incident-snapshot')
      return collectHangMachineSnapshot(signal, () => readMacPressure(options.workerEntry, signal))
    })
  return {
    enrich: (record) => {
      if (options.isStopped() || !options.hasRecord(record.id)) {
        return
      }
      if (collector) {
        collector.abort()
        return
      }
      const controller = new AbortController()
      collector = controller
      const load = async (): Promise<void> => {
        if (record.kind === 'heartbeat-stall') {
          const readContext =
            options.deps?.readCompletedContext ??
            (await import('./hang-incident-snapshot')).readCompletedHangContext
          if (controller.signal.aborted || options.isStopped()) {
            return
          }
          const completedSpans = await readContext(options.tracePath)
          if (!controller.signal.aborted && !options.isStopped()) {
            options.update(record.id, { completedSpans })
          }
        }
        if (controller.signal.aborted || options.isStopped()) {
          return
        }
        const machine = await collectMachine(controller.signal)
        if (!controller.signal.aborted && !options.isStopped()) {
          options.update(record.id, { machine })
        }
      }
      void load()
        .catch(() => {
          // The durable baseline already records unavailable optional evidence as unknown.
        })
        .finally(() => {
          if (collector === controller) {
            collector = null
          }
        })
    },
    abort: () => {
      collector?.abort()
    }
  }
}

type PowerEventMessage = Extract<MainToHangWatchdogWorkerMessage, { type: 'power-event' }>

export function createPowerReceiptState(checkIntervalMs: number): {
  openReceiptWindow: (id: string) => void
  clearReceiptWindow: () => void
  suspendedSince: (startedAt: number) => boolean
  sleepAssociation: (
    kind: HangObservation['kind'],
    startedAt: number,
    now: number
  ) => { initialSleepAssociated: boolean; powerEvents: HangPowerReceipt[] }
  handlePowerEvent: (
    message: PowerEventMessage,
    find: (id: string) => HangObservation | undefined,
    update: (id: string, change: Partial<HangObservation>) => void
  ) => void
} {
  let recentPower: HangPowerReceipt[] = []
  let sleepPeriod: SleepPeriod | null = null
  let receiptWindow: { id: string; until: number; remaining: number } | null = null
  return {
    openReceiptWindow: (id) => {
      receiptWindow = { id, until: Date.now() + checkIntervalMs, remaining: 4 }
    },
    clearReceiptWindow: () => {
      receiptWindow = null
    },
    suspendedSince: (startedAt) =>
      suspendedSince(recentPower, startedAt) ||
      (sleepPeriod !== null &&
        (sleepPeriod.resumeAt !== null
          ? sleepPeriod.resumeAt > startedAt
          : sleepPeriod.suspend.observedAt >= startedAt - checkIntervalMs)),
    sleepAssociation: (kind, startedAt, now) =>
      sleepAssociation({ kind, startedAt, now, sleepPeriod, recentPower, checkIntervalMs }),
    handlePowerEvent: (message, find, update) => {
      const receipt = parsePowerReceipt({ ...message, receivedAt: Date.now() })
      if (!receipt) {
        return
      }
      recentPower = [...recentPower, receipt].slice(-4)
      if (receipt.event === 'suspend') {
        sleepPeriod = { suspend: receipt, resumeAt: null }
      } else if (receipt.event === 'resume' && sleepPeriod) {
        sleepPeriod.resumeAt = receipt.observedAt
      }
      if (
        receiptWindow &&
        receiptWindow.remaining > 0 &&
        receipt.receivedAt <= receiptWindow.until
      ) {
        const record = find(receiptWindow.id)
        if (record) {
          receiptWindow.remaining--
          update(record.id, { powerEvents: [...record.powerEvents, receipt].slice(-4) })
        }
      }
    }
  }
}
