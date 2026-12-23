import { AsyncLocalStorage } from 'node:async_hooks'
import type { WebContents } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { DEBUGGER_COMMAND_TIMEOUT_MS } from '../screencast/browser-screencast-debugger-command'

type Restore = 'viewer' | 'command'
type MetricsWrites = {
  attempt: number
  metrics: number
  visible: number
  pending: number
  resume: Partial<Record<Restore, () => void>>
}

const writesByGuest = new WeakMap<WebContents, MetricsWrites>()

function beginWrite(guest: WebContents): MetricsWrites {
  const writes = writesByGuest.get(guest) ?? {
    attempt: 0,
    metrics: 0,
    visible: 0,
    pending: 0,
    resume: {}
  }
  writes.attempt++
  writesByGuest.set(guest, writes)
  return writes
}

// Every attempt invalidates screencast caches. Only successful writes supersede a restore.
export function readGuestDeviceMetricsEpoch(guest: WebContents): number {
  return writesByGuest.get(guest)?.attempt ?? 0
}

export function bumpGuestDeviceMetricsEpoch(guest: WebContents): number {
  const writes = beginWrite(guest)
  writes.metrics = writes.attempt
  return writes.attempt
}

// A visible-area write owns the surface dimensions without replacing device emulation.
export function hasNewerVisibleSize(guest: WebContents, epoch: number | undefined): boolean {
  return epoch !== undefined && (writesByGuest.get(guest)?.visible ?? 0) > epoch
}

export function canRestoreGuestMetrics(
  guest: WebContents,
  epoch: number,
  resume: () => void,
  source: Restore = 'viewer'
): boolean {
  const writes = writesByGuest.get(guest)
  if (!writes) {
    return true
  }
  if (writes.metrics > epoch) {
    return false
  }
  if (writes.pending === 0) {
    return true
  }
  writes.resume[source] = AsyncLocalStorage.bind(resume)
  return false
}

export function beginGuestMetricsWrite(
  guest: WebContents,
  method: string,
  onMetricsApplied?: (epoch: number) => void
): { confirm: (result: unknown) => unknown; finish: () => void } {
  const writes = beginWrite(guest)
  const { attempt } = writes
  const key = method === 'Emulation.setVisibleSize' ? 'visible' : 'metrics'
  writes.pending++
  return {
    confirm(result) {
      writes[key] = Math.max(writes[key], attempt)
      onMetricsApplied?.(attempt)
      return result
    },
    finish() {
      if (--writes.pending === 0) {
        const { viewer, command } = writes.resume
        writes.resume = {}
        viewer?.()
        command?.()
      }
    }
  }
}

type Setting = 'touch' | 'identity'
type SettingWrites = { issued: number; confirmed: number; pending: number; settled?: () => void }
const debuggerSettings = new WeakMap<WebContents, Partial<Record<Setting, SettingWrites>>>()
let settingSequence = 0

export function readSettingsEpoch(): number {
  return settingSequence
}

// External debugger settings remain independent of the manager's own preset writes.
export function trackDebuggerSetting(
  guest: WebContents,
  method: string,
  sent: Promise<unknown>
): Promise<unknown> {
  let setting: Setting
  if (method === 'Emulation.setTouchEmulationEnabled') {
    setting = 'touch'
  } else if (
    method === 'Emulation.setUserAgentOverride' ||
    method === 'Network.setUserAgentOverride'
  ) {
    setting = 'identity'
  } else {
    return sent
  }
  const sequence = ++settingSequence
  const settings = debuggerSettings.get(guest) ?? {}
  const writes = settings[setting] ?? { issued: 0, confirmed: 0, pending: 0 }
  // Chromium can apply a setting long before the debugger replies.
  writes.issued = sequence
  writes.pending++
  settings[setting] = writes
  debuggerSettings.set(guest, settings)
  return sent
    .then((result) => {
      writes.confirmed = Math.max(writes.confirmed, sequence)
      return result
    })
    .finally(() => {
      if (--writes.pending === 0) {
        writes.issued = writes.confirmed
        writes.settled?.()
      }
    })
}

export type ViewportAttempt = Partial<Record<Setting, number>> & {
  device?: boolean
  onMetricsApplied: (epoch: number) => void
}

// Recovery can undo only steps this attempt reached and a debugger has not since replaced.
export async function applyViewportSetting(
  guest: WebContents,
  setting: Setting,
  { attempt, rollback }: { attempt?: ViewportAttempt; rollback?: ViewportAttempt },
  apply: () => Promise<boolean>
): Promise<boolean> {
  if (rollback) {
    const since = rollback[setting]
    if (since === undefined) {
      return true
    }
    const writes = debuggerSettings.get(guest)?.[setting]
    if (writes && writes.confirmed <= since && writes.issued > since) {
      // The per-page queue admits one restore. A rejected debugger call leaves the old value.
      const settled = new Promise<void>((resolve) => {
        writes.settled = resolve
      })
      await withTimeout(settled, DEBUGGER_COMMAND_TIMEOUT_MS, undefined)
      writes.settled = undefined
    }
    if (writes && writes.issued > since) {
      return true
    }
  } else if (attempt) {
    attempt[setting] = settingSequence
  }
  return apply()
}
