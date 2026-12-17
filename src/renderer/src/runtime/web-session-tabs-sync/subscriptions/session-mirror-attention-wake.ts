import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'

export const SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS = 10_000

type SessionMirrorWaker = (environmentId: string, hiddenSince?: number) => boolean | void
type PendingWake = {
  hiddenSince: number
  generation: number
  revision: number | undefined
  expiry: ReturnType<typeof setTimeout>
}

const wakers = new Set<SessionMirrorWaker>()
const pending = new Map<string, PendingWake>()
let hiddenSince: number | undefined

function forget(environmentId: string): void {
  clearTimeout(pending.get(environmentId)?.expiry)
  pending.delete(environmentId)
}

// Client events can precede the first mirror effect, including on a newly paired host.
export function trackSessionMirrorVisibility(): () => void {
  const clear = (): void => {
    hiddenSince = undefined
    for (const id of pending.keys()) {
      forget(id)
    }
  }
  const update = (): void => {
    if (getWindowParkVisible()) {
      clear()
    } else {
      hiddenSince ??= Date.now()
    }
  }
  update()
  const unsubscribe = subscribeWindowParkVisibility(update)
  return () => {
    unsubscribe()
    clear()
  }
}

export function registerSessionMirrorAttentionWaker(waker: SessionMirrorWaker): () => void {
  wakers.add(waker)
  for (const [id, wake] of pending) {
    if (
      wake.generation !== getRuntimeEnvironmentConnectionGeneration(id) ||
      wake.revision !== getRuntimeEnvironmentRevision(id) ||
      waker(id, wake.hiddenSince) !== false
    ) {
      forget(id)
    }
  }
  return () => {
    wakers.delete(waker)
  }
}

export function wakeSessionMirrorsForAgentAttention(environmentId: string): void {
  let handled = false
  for (const waker of wakers) {
    if (waker(environmentId) !== false) {
      handled = true
    }
  }
  if (!handled && !getWindowParkVisible()) {
    forget(environmentId)
    pending.set(environmentId, {
      hiddenSince: hiddenSince ?? Date.now(),
      generation: getRuntimeEnvironmentConnectionGeneration(environmentId),
      revision: getRuntimeEnvironmentRevision(environmentId),
      expiry: setTimeout(() => forget(environmentId), SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS)
    })
  }
}
