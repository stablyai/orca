import type { FocusTerminalPaneDetail } from '@/constants/terminal'
import {
  activitySurfaceRevealReady,
  getActivitySurfaceReveal,
  isActivitySurfaceSelected
} from '@/lib/workspace/activation/activity-surface-reveal'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'

type FocusDetail = FocusTerminalPaneDetail & { worktreeId: string }
type FocusReceiver = { tabId: string; receive: (detail: FocusDetail) => void }

const readyReceivers = new Map<string, FocusReceiver>()
let pending: FocusDetail | undefined
let removePending: (() => void) | undefined

function readyReveal(worktreeId: string, tabId: string) {
  return getActivitySurfaceReveal(
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ? 'floating' : 'main',
    tabId,
    worktreeId
  )
}

function queueDelivery(detail: FocusDetail, ready: FocusReceiver): void {
  const { worktreeId, tabId, signal } = detail
  const reveal = readyReveal(worktreeId, tabId)
  if (signal?.aborted || !detail.leafId) {
    activitySurfaceRevealReady(reveal)
    return
  }
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    try {
      if (isActivitySurfaceSelected(worktreeId, tabId)) {
        ready.receive(detail)
      }
    } finally {
      activitySurfaceRevealReady(reveal)
    }
    return
  }
  const releaseFocusFrame = reveal?.holdForFocusFrame()
  const detach = (): void => {
    signal?.removeEventListener('abort', cancel)
    releaseFocusFrame?.()
  }
  const finish = (): void => {
    detach()
    activitySurfaceRevealReady(reveal)
  }
  const cancel = (): void => {
    cancelAnimationFrame(frame)
    finish()
  }
  const frame = requestAnimationFrame(() => {
    if (signal?.aborted || !isActivitySurfaceSelected(worktreeId, tabId)) {
      finish()
      return
    }
    const receiver = readyReceivers.get(worktreeId)
    if (receiver?.tabId !== tabId) {
      detach()
      requestActivityTerminalLeafFocus(detail)
      return
    }
    try {
      receiver.receive(detail)
    } finally {
      finish()
    }
  })
  signal?.addEventListener('abort', cancel, { once: true })
}

export function requestActivityTerminalLeafFocus(detail: FocusDetail): void {
  removePending?.()
  const receiver = readyReceivers.get(detail.worktreeId)
  if (receiver?.tabId === detail.tabId) {
    queueDelivery(detail, receiver)
    return
  }
  if (detail.signal?.aborted) {
    return
  }
  const cancel = (): void => {
    detail.signal?.removeEventListener('abort', cancel)
    if (pending === detail) {
      pending = undefined
      removePending = undefined
    }
  }
  pending = detail
  removePending = cancel
  detail.signal?.addEventListener('abort', cancel, { once: true })
}

export function registerActivityTerminalFocusReceiver(
  worktreeId: string,
  tabId: string,
  receive: FocusReceiver['receive']
): () => void {
  const receiver = { tabId, receive }
  readyReceivers.set(worktreeId, receiver)
  if (pending?.worktreeId === worktreeId && pending.tabId === tabId) {
    const detail = pending
    removePending?.()
    queueDelivery(detail, receiver)
  } else {
    activitySurfaceRevealReady(readyReveal(worktreeId, tabId))
  }
  return () => {
    if (readyReceivers.get(worktreeId) === receiver) {
      readyReceivers.delete(worktreeId)
    }
  }
}
