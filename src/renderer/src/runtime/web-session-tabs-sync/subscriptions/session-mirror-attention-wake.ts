import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { hasHostSessionMirrorHydrated } from '../hydration/host-session-mirror-hydration'
import type { HostSessionMirrorPatchFrame } from '../hydration/mirror-settle'

export const SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS = 10_000

type SessionMirrorWaker = (
  environmentId: string,
  hiddenSince?: number,
  holdMs?: number
) => boolean | void
type PendingWake = {
  key: string
  environmentId: string
  hiddenSince?: number
  receivedAt: number
  generation: number
  revision: number | undefined
  expiry: ReturnType<typeof setTimeout>
}

const wakers = new Set<SessionMirrorWaker>()
const pending = new Map<string, PendingWake>()
let hiddenSince: number | undefined

function forget(key: string): void {
  clearTimeout(pending.get(key)?.expiry)
  pending.delete(key)
}

function remaining(wake: PendingWake): number {
  if (
    wake.generation !== getRuntimeEnvironmentConnectionGeneration(wake.environmentId) ||
    wake.revision !== getRuntimeEnvironmentRevision(wake.environmentId)
  ) {
    return 0
  }
  return wake.receivedAt + SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS - Date.now()
}

export function trackSessionMirrorVisibility(): () => void {
  const update = (): void => {
    hiddenSince = getWindowParkVisible() ? undefined : (hiddenSince ?? Date.now())
  }
  update()
  const unsubscribe = subscribeWindowParkVisibility(update)
  return () => {
    unsubscribe()
    hiddenSince = undefined
    for (const key of pending.keys()) {
      forget(key)
    }
  }
}

export function registerSessionMirrorAttentionWaker(waker: SessionMirrorWaker): () => void {
  wakers.add(waker)
  // A host set change replaces even streams still waiting for their opening inventory.
  for (const [key, wake] of pending) {
    const holdMs = remaining(wake)
    if (holdMs <= 0) {
      forget(key)
    } else if (!getWindowParkVisible()) {
      waker(wake.environmentId, wake.hiddenSince ?? hiddenSince, holdMs)
    }
  }
  return () => {
    wakers.delete(waker)
  }
}

export function wakeSessionMirrorsForAgentAttention(
  environmentId: string,
  worktreeId: string
): void {
  let handled = false
  for (const waker of wakers) {
    if (waker(environmentId) !== false) {
      handled = true
    }
  }
  const visible = getWindowParkVisible()
  if (visible && handled && hasHostSessionMirrorHydrated(environmentId, worktreeId)) {
    return
  }
  const key = `${environmentId}\0${worktreeId}`
  const receivedAt = Date.now()
  forget(key)
  pending.set(key, {
    key,
    environmentId,
    hiddenSince: visible ? undefined : (hiddenSince ?? receivedAt),
    receivedAt,
    generation: getRuntimeEnvironmentConnectionGeneration(environmentId),
    revision: getRuntimeEnvironmentRevision(environmentId),
    expiry: setTimeout(() => forget(key), SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS)
  })
}

// Bootstrap, the active workspace or the global stream can win the race to commit a row.
export function pendingSessionMirrorAttention(
  frames: readonly HostSessionMirrorPatchFrame[]
): Map<NonNullable<HostSessionMirrorPatchFrame['source']>, PendingWake> | undefined {
  if (!pending.size) {
    return
  }
  const matches = new Map<NonNullable<HostSessionMirrorPatchFrame['source']>, PendingWake>()
  for (const frame of frames) {
    const key = `${frame.environmentId}\0${frame.worktreeId}`
    const wake = pending.get(key)
    if (
      wake &&
      frame.source &&
      frame.decision.apply &&
      frame.expectedEnvironmentConnectionGeneration === wake.generation &&
      frame.expectedEnvironmentPairingRevision === wake.revision &&
      remaining(wake) > 0
    ) {
      matches.set(frame.source, wake)
    }
  }
  return matches
}

export function acceptSessionMirrorAttention(wake: PendingWake): void {
  if (pending.get(wake.key) === wake) {
    forget(wake.key)
  }
}
