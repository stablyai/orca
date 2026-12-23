import { createContext, useEffect, useRef, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreFields } from '@/store/use-app-store-keys'
import {
  watchHeldRename,
  watchPendingSidebarRename
} from '@/components/sidebar/worktree-list/navigation/watch-pending-sidebar-rename'
import {
  requestScrollToCurrentWorkspaceRevealAndRename,
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { appStoreActions } from '@/store/actions'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  handPendingRevealToBots,
  isPendingBotsReveal
} from '@/components/sidebar/worktree-list/navigation/bots-pending-reveal'
import {
  sidebarRevealTargetKey,
  type SidebarBotsRevealTarget
} from '../../../../shared/sidebar-list/sidebar-reveal-target'
import type { BotsRevealRequest } from './bots-sidebar-reveal-context'
import type { BotsRevealEntry } from './bots-sidebar-reveal-dom'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

// Long enough for a paired server's chat read.
const BOTS_REVEAL_MAX_WAIT_MS = 10_000

let heldWorkerRename: { cancel: () => void; replay: () => void } | undefined
let botsRevealListeners = 0

export function requestBotWorkerRename(target: SidebarBotsRevealTarget): void {
  heldWorkerRename?.cancel()
  const { pendingRevealWorktree } = useAppStore.getState()
  // An activation of the same Worker must not replace the newer rename when the list mounts.
  if (pendingRevealWorktree && isPendingBotsReveal(pendingRevealWorktree)) {
    appStoreActions.clearPendingRevealWorktreeId(pendingRevealWorktree)
  }
  if (botsRevealListeners > 0) {
    requestScrollToCurrentWorkspaceRevealAndRename()
    return
  }
  const targetKey = sidebarRevealTargetKey(target)
  const requestKeys = [
    'pendingRevealWorktree',
    'pendingRevealSidebarRow',
    'renamingWorktreeId'
  ] as const
  const queued = useAppStore.getState()
  const cancel = (): void => {
    heldWorkerRename = undefined
    stopInput()
    stopRequests()
    window.clearTimeout(timeout)
    window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, cancel)
  }
  const stopInput = watchHeldRename(cancel)
  const stopRequests = subscribeAppStoreKeys(requestKeys, () => {
    const state = useAppStore.getState()
    if (requestKeys.some((key) => state[key] && state[key] !== queued[key])) {
      cancel()
    }
  })
  const timeout = window.setTimeout(cancel, BOTS_REVEAL_MAX_WAIT_MS)
  heldWorkerRename = {
    cancel,
    replay: () => {
      cancel()
      if (sidebarRevealTargetKey(readSidebarRevealTarget()) === targetKey) {
        requestScrollToCurrentWorkspaceRevealAndRename()
      }
    }
  }
  window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, cancel)
}

export type BotsRevealIntent = {
  sourceKey: string
  pending: PendingSidebarWorktreeReveal | null
  beginRename: boolean
  keyboardBot: string | undefined
  glow: boolean
  expiresAt: number
}

// The main sidebar keeps this slot while a visible Bots section changes layout.
export const RetainedBotsReveal = createContext<{ current: BotsRevealIntent | null } | null>(null)

export type LiveBotsRevealRequest = {
  request: BotsRevealRequest
  intent: BotsRevealIntent
  revealedDepth: 0 | 1 | 2 | 3
  revealedElement: HTMLElement | null
  settled: boolean
  sought: boolean
  frames: number[]
  timer?: number
}

export function disposeBotsRevealRequest(entry: LiveBotsRevealRequest, keepPending: boolean): void {
  entry.frames.forEach((frame) => window.cancelAnimationFrame(frame))
  window.clearTimeout(entry.timer)
  if (keepPending) {
    entry.intent.beginRename = entry.request.beginRename
  } else {
    clearBotsRevealPending(entry.intent)
  }
}

export function clearBotsRevealPending(intent: BotsRevealIntent): void {
  if (intent.pending) {
    appStoreActions.clearPendingRevealWorktreeId(intent.pending)
  }
}

export function readRetainedBotsTarget(intent: BotsRevealIntent): SidebarBotsRevealTarget | null {
  const { pendingRevealWorktree, pendingRevealSidebarRow } = useAppStore.getState()
  if (
    performance.now() >= intent.expiresAt ||
    pendingRevealSidebarRow ||
    pendingRevealWorktree !== intent.pending ||
    (intent.pending && !isPendingBotsReveal(intent.pending))
  ) {
    return null
  }
  const target = readSidebarRevealTarget()
  return target.section === 'bots' && sidebarRevealTargetKey(target) === intent.sourceKey
    ? target
    : null
}

export function useBotsRevealHandoff({
  live,
  retained,
  entries,
  homeWorkers,
  start,
  stop
}: {
  live: RefObject<LiveBotsRevealRequest | null>
  retained: { current: BotsRevealIntent | null } | null
  entries: readonly BotsRevealEntry[]
  homeWorkers: readonly BotHomeWorkersEntry[]
  start: (target: SidebarBotsRevealTarget, intent: BotsRevealIntent) => void
  stop: (entry: LiveBotsRevealRequest | null) => void
}): void {
  const handingOff = useRef<PendingSidebarWorktreeReveal | null>(null)
  useEffect(() => {
    const onRequest = (event: Event): void => {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as ScrollToCurrentWorkspaceRevealRequestDetail | undefined)
          : undefined
      if (detail?.target?.type === 'sidebar-row') {
        return
      }
      const target = readSidebarRevealTarget()
      const keyboardBot = detail?.target?.keyboardBotEntryKey
      if (target.section !== 'bots' || (keyboardBot && keyboardBot !== target.entryKey)) {
        return
      }
      const previous = retained?.current
      stop(live.current)
      if (previous?.pending && previous.pending !== handingOff.current) {
        clearBotsRevealPending(previous)
      }
      start(target, {
        sourceKey: sidebarRevealTargetKey(target),
        pending: handingOff.current,
        beginRename: Boolean(detail && 'beginRename' in detail && detail.beginRename),
        keyboardBot,
        glow: detail?.highlight !== false,
        expiresAt: performance.now() + BOTS_REVEAL_MAX_WAIT_MS
      })
    }
    botsRevealListeners++
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    const held = heldWorkerRename
    const frame =
      held &&
      window.requestAnimationFrame(() => {
        if (heldWorkerRename === held) {
          held.replay()
        }
      })
    return () => {
      botsRevealListeners--
      if (frame !== undefined) {
        window.cancelAnimationFrame(frame)
      }
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    }
  }, [live, retained, start, stop])

  const pending = useAppStoreFields(['activeView', 'pendingRevealWorktree'], (state) =>
    state.activeView === 'terminal' ? state.pendingRevealWorktree : null
  )
  useEffect(() => {
    const suspended = retained?.current
    if (!suspended && (!pending || pending.rowKey)) {
      return
    }
    const stopWatching =
      !live.current && suspended?.beginRename
        ? watchPendingSidebarRename(
            () => null,
            () => {
              suspended.beginRename = false
            }
          )
        : undefined
    const frame = window.requestAnimationFrame(() => {
      stopWatching?.()
      if (suspended && retained?.current === suspended && !live.current) {
        const target = readRetainedBotsTarget(suspended)
        if (target) {
          start(target, suspended)
          return
        }
        retained.current = null
        clearBotsRevealPending(suspended)
      }
      if (!pending || live.current?.intent.pending === pending) {
        return
      }
      handPendingRevealToBots(pending, handingOff)
    })
    return () => {
      stopWatching?.()
      window.cancelAnimationFrame(frame)
    }
  }, [pending, entries, homeWorkers, live, retained, start])
}
