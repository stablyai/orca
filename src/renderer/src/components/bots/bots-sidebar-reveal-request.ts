import { createContext, useContext, useEffect } from 'react'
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
const HANDOFF_MOUNT_MS = 500

let heldWorkerRename: { cancel: () => void; replay: () => void } | undefined
let botsRevealListeners = 0

function subscribeBotsReveal(listener: (event: Event) => void): () => void {
  botsRevealListeners++
  window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, listener)
  return () => {
    botsRevealListeners--
    window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, listener)
  }
}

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
  renameRequested: boolean
  beginRename: boolean
  keyboardBot: string | undefined
  glow: boolean
  expiresAt: number
  replayed?: boolean
  mountUntil?: number
}

// The main sidebar keeps this slot while a visible Bots section changes layout.
export function createRetainedBotsReveal() {
  let intent: BotsRevealIntent | null = null
  return {
    get: () => intent,
    set: (next: BotsRevealIntent | null) => {
      intent = next
    }
  }
}

export const RetainedBotsReveal = createContext<ReturnType<typeof createRetainedBotsReveal> | null>(
  null
)

export type LiveBotsRevealRequest = {
  request: BotsRevealRequest & BotsRevealIntent
  stopWatching?: () => void
  revealedDepth: 0 | 1 | 2 | 3
  revealedElement: HTMLElement | null
  phase: 'pending' | 'settling' | 'settled'
  sought: boolean
  frames: number[]
  timer?: number
}

export function watchWorkerRename(request: BotsRevealIntent, root: () => Node | null) {
  if (request.beginRename) {
    return watchPendingSidebarRename(root, () => {
      request.beginRename = false
    })
  }
  return undefined
}

export function readRetainedBotsTarget(intent: BotsRevealIntent): SidebarBotsRevealTarget | null {
  const { pendingRevealWorktree, pendingRevealSidebarRow } = useAppStore.getState()
  if (
    pendingRevealWorktree ||
    pendingRevealSidebarRow ||
    performance.now() >= (intent.mountUntil ?? intent.expiresAt + HANDOFF_MOUNT_MS)
  ) {
    return null
  }
  const target = readSidebarRevealTarget()
  return target.section === 'bots' && sidebarRevealTargetKey(target) === intent.sourceKey
    ? target
    : null
}

export function useBotsRevealHandoff(
  start: (target: SidebarBotsRevealTarget, intent: BotsRevealIntent) => void,
  entries: readonly BotsRevealEntry[],
  homeWorkers: readonly BotHomeWorkersEntry[]
): void {
  const retained = useContext(RetainedBotsReveal)
  useEffect(() => {
    const onRequest = (event: Event): void => {
      const detail: ScrollToCurrentWorkspaceRevealRequestDetail | undefined =
        event instanceof CustomEvent ? event.detail : undefined
      if (detail?.target?.type === 'sidebar-row') {
        return
      }
      const target = readSidebarRevealTarget()
      const keyboardBot = detail?.target?.keyboardBotEntryKey
      if (target.section !== 'bots' || (keyboardBot && keyboardBot !== target.entryKey)) {
        return
      }
      const beginRename = Boolean(detail && 'beginRename' in detail && detail.beginRename)
      start(target, {
        sourceKey: sidebarRevealTargetKey(target),
        renameRequested: beginRename,
        beginRename,
        keyboardBot,
        glow: detail?.highlight !== false,
        expiresAt: performance.now() + BOTS_REVEAL_MAX_WAIT_MS
      })
    }
    const unsubscribe = subscribeBotsReveal(onRequest)
    const held = heldWorkerRename
    const suspended = retained?.get()
    const stopWatching = suspended && watchWorkerRename(suspended, () => null)
    const frame = window.requestAnimationFrame(() => {
      stopWatching?.()
      if (held && heldWorkerRename === held) {
        held.replay()
      } else if (suspended && retained?.get() === suspended) {
        retained.set(null)
        const target = readRetainedBotsTarget(suspended)
        if (target) {
          // Allow one virtual seek and mount window across all late replacements.
          const mountUntil = Math.min(performance.now(), suspended.expiresAt) + HANDOFF_MOUNT_MS
          if (!suspended.mountUntil && mountUntil > suspended.expiresAt) {
            suspended.mountUntil = mountUntil
          }
          start(target, { ...suspended, replayed: true })
        }
      }
    })
    return () => {
      unsubscribe()
      stopWatching?.()
      window.cancelAnimationFrame(frame)
    }
  }, [retained, start])

  const pending = useAppStoreFields(['activeView', 'pendingRevealWorktree'], (state) =>
    state.activeView === 'terminal' ? state.pendingRevealWorktree : null
  )
  useEffect(() => {
    if (!pending || pending.rowKey) {
      return
    }
    const frame = window.requestAnimationFrame(() => handPendingRevealToBots(pending))
    return () => window.cancelAnimationFrame(frame)
  }, [pending, entries, homeWorkers])
}
