import { AsyncLocalStorage } from 'node:async_hooks'
import type { WebContents } from 'electron'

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
