import { AsyncLocalStorage } from 'node:async_hooks'
import type { WebContents } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { changeOffscreenPageViewport } from '../../backends/offscreen-page-viewport-capture-gate'
import * as cdp from '../screencast/browser-screencast-debugger-command'

type MetricsWrites = {
  attempt: number
  metrics: number
  visible: number
  pending: number
  resume: { viewer?: () => void; command?: () => void; shared?: PromiseWithResolvers<boolean> }
}
const writesByGuest = new WeakMap<WebContents, MetricsWrites>()

function beginWrite(guest: WebContents): MetricsWrites {
  let writes = writesByGuest.get(guest)
  if (!writes) {
    writes = { attempt: 0, metrics: 0, visible: 0, pending: 0, resume: {} }
    writesByGuest.set(guest, writes)
  }
  writes.attempt++
  return writes
}

// Every attempt invalidates screencast caches. Only successful writes supersede a restore.
export const readGuestDeviceMetricsEpoch = (guest: WebContents): number =>
  writesByGuest.get(guest)?.attempt ?? 0

export function bumpGuestDeviceMetricsEpoch(guest: WebContents): number {
  const writes = beginWrite(guest)
  writes.metrics = writes.attempt
  return writes.metrics
}

// A visible-area write owns the surface dimensions without replacing device emulation.
export const hasNewerVisibleSize = (guest: WebContents, epoch?: number): boolean =>
  epoch !== undefined && (writesByGuest.get(guest)?.visible ?? 0) > epoch

export function canRestoreGuestMetrics(
  guest: WebContents,
  epoch: number,
  defer: (writes: MetricsWrites) => () => void,
  source: 'viewer' | 'command' = 'viewer'
): boolean {
  const writes = writesByGuest.get(guest)
  if (!writes?.pending || writes.metrics > epoch || writes.metrics === writes.attempt) {
    return !writes || writes.metrics <= epoch
  }
  writes.resume[source] = AsyncLocalStorage.bind(defer(writes))
  return false
}

export function restoreViewerMetrics(
  guest: WebContents,
  epoch: () => number,
  run: (ready: () => boolean) => Promise<boolean>
): Promise<boolean> {
  let done = Promise.withResolvers<boolean>()
  done.promise = withTimeout(done.promise, cdp.DEBUGGER_COMMAND_TIMEOUT_MS, false)
  const enqueue = async (): Promise<void> => {
    let report: typeof done.resolve | undefined = done.resolve
    const defer = ({ resume }: MetricsWrites): (() => void) => {
      // Run the latest restore, but share the first caller's result and deadline.
      if (resume.shared && resume.shared !== done) {
        done.resolve(resume.shared.promise)
        done = resume.shared
      }
      resume.shared = done
      report = undefined
      return enqueue
    }
    const ok = await run(() => canRestoreGuestMetrics(guest, epoch(), defer)).catch(() => false)
    report?.(ok)
  }
  void enqueue()
  return done.promise
}

export function writeGuestMetrics(
  guest: WebContents,
  method: string,
  send: (() => Promise<unknown>) | Promise<unknown>,
  onApplied?: (epoch: number) => void
): Promise<unknown> {
  const writes = beginWrite(guest)
  const { attempt } = writes
  const key = method === 'Emulation.setVisibleSize' ? 'visible' : 'metrics'
  writes.pending++
  const commit = async (): Promise<unknown> => {
    try {
      const result = await (typeof send === 'function' ? send() : send)
      writes[key] = Math.max(writes[key], attempt)
      onApplied?.(attempt)
      return result
    } finally {
      if (--writes.pending === 0) {
        const { viewer, command } = writes.resume
        writes.resume = {}
        viewer?.()
        command?.()
      }
    }
  }
  // The viewer submits its pair of commands together inside the capture gate.
  return typeof send === 'function'
    ? changeOffscreenPageViewport(guest, () => cdp.runDebuggerCommandWithTimeout(method, commit))
    : commit()
}

export type ViewportSetting = 'touch' | 'mouse' | 'identity'
type Setting = ViewportSetting
type SettingWrites = { issued: number; confirmed: number; pending: number; settled?: () => void }
const debuggerSettings = new WeakMap<WebContents, Partial<Record<Setting, SettingWrites>>>()
let settingSequence = 0
export const readSettingsEpoch = (): number => settingSequence
const settingMethods = new Map<string, Setting>([
  ['Emulation.setTouchEmulationEnabled', 'touch'],
  ['Emulation.setEmitTouchEventsForMouse', 'mouse'],
  ['Emulation.setUserAgentOverride', 'identity'],
  ['Network.setUserAgentOverride', 'identity']
])

export function beginViewportSetting(guest: WebContents, setting: Setting): number {
  delete debuggerSettings.get(guest)?.[setting]?.settled
  return settingSequence
}

export async function trackDebuggerSetting(
  guest: WebContents,
  method: string,
  sent: Promise<unknown>
): Promise<unknown> {
  const setting = settingMethods.get(method)
  if (!setting) {
    return sent
  }
  const settings = debuggerSettings.get(guest) ?? {}
  const writes = (settings[setting] ??= { issued: 0, confirmed: 0, pending: 0 })
  const sequence = ++settingSequence
  writes.issued = sequence
  writes.pending++
  debuggerSettings.set(guest, settings)
  try {
    const result = await sent
    writes.confirmed = Math.max(writes.confirmed, sequence)
    return result
  } finally {
    if (--writes.pending === 0) {
      writes.issued = writes.confirmed
      const settled = writes.settled
      writes.settled = undefined
      settled?.()
    }
  }
}

export type ViewportAttempt = Partial<Record<Setting, number>> & {
  device?: 'live' | 'deferred' | 'cleared'
  onMetricsApplied: (epoch: number) => void
  onDeferredSettingFailure?: (setting: Setting, since: number) => void
}

const SETTING_SETTLE_TIMEOUT = Symbol('setting-settle-timeout')

// Recovery can undo only steps this attempt reached and a debugger has not since replaced.
export async function applyViewportSetting(
  guest: WebContents,
  setting: Setting,
  { attempt, rollback }: { attempt?: ViewportAttempt; rollback?: ViewportAttempt },
  apply: () => Promise<boolean>
): Promise<boolean> {
  if (rollback) {
    const since = rollback[setting]
    const writes = debuggerSettings.get(guest)?.[setting]
    if (since === undefined || (writes && writes.confirmed > since)) {
      return true
    }
    if (writes && writes.issued > since) {
      // The debugger can reject after the caller deadline. A later manager write cancels recovery.
      let timedOut = false
      const settled = new Promise<boolean | typeof SETTING_SETTLE_TIMEOUT>((resolve) => {
        writes.settled = AsyncLocalStorage.bind(() =>
          resolve(
            writes.confirmed > since ||
              apply()
                .catch(() => false)
                .then((ok) => {
                  if (timedOut && !ok) {
                    rollback.onDeferredSettingFailure?.(setting, since)
                  }
                  return ok
                })
          )
        )
      })
      const result = await withTimeout(
        settled,
        cdp.DEBUGGER_COMMAND_TIMEOUT_MS,
        SETTING_SETTLE_TIMEOUT
      )
      if (result === SETTING_SETTLE_TIMEOUT) {
        timedOut = true
        return true
      }
      return result
    }
  }
  const epoch = beginViewportSetting(guest, setting)
  if (attempt) {
    attempt[setting] = epoch
  }
  return apply()
}
