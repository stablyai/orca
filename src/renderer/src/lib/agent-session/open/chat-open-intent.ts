import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { StructuredSessionOpenSource } from '../../../../../shared/agent-session/view/open-structured-agent-session'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  cancelPendingBotThreadOpen,
  botThreadPaneHoverIsFocusing,
  botThreadOpenRevision
} from './bot-thread-open-lifecycle'

export type ChatOpenIntent = {
  moved: () => boolean
  linkOpened: () => boolean
  navigate: <T>(action: () => T) => T
  stop: () => void
}

type OpenWatch = {
  key?: string
  links: number
  users: number
  navigating: boolean
  observers?: Set<(state: AppState) => void>
  unsubscribe?: () => void
}

let active: OpenWatch | undefined

export function historyChatOpenKey(
  source: StructuredSessionOpenSource,
  hostId: ExecutionHostId
): string | undefined {
  return source.kind === 'history'
    ? `${hostId}\0${source.structuredSession.workspaceId}\0${source.structuredSession.sessionId}`
    : undefined
}

function retire(watch: OpenWatch): void {
  if (active === watch) {
    active = undefined
    watch.observers?.clear()
    watch.unsubscribe?.()
  }
}

export function observeActiveChatOpen(observe: (state: AppState) => void): () => void {
  const watch = active
  if (!watch) {
    return () => {}
  }
  watch.observers ??= new Set()
  watch.observers.add(observe)
  return () => {
    watch.observers?.delete(observe)
  }
}

export function cancelPendingChatOpen(): void {
  if (active) {
    retire(active)
  }
}

function navigateWithin<T>(watch: OpenWatch, action: () => T): T {
  watch.navigating = true
  try {
    return action()
  } finally {
    watch.navigating = false
  }
}

/** Runs a pending open's own navigation, for a step of it that holds no intent. */
export function navigateInActiveChatOpen<T>(action: () => T): T {
  return active ? navigateWithin(active, action) : action()
}

/** A newer open or workspace navigation replaces the current intent. Duplicate opens share it. */
export function watchChatOpenIntent(key?: string): ChatOpenIntent {
  const links = botThreadOpenRevision()
  if (active && (key === undefined || active.key !== key || active.links !== links)) {
    cancelPendingChatOpen()
  }
  const watch = (active ??= { key, links, users: 0, navigating: false })
  if (!watch.unsubscribe) {
    watch.unsubscribe = useAppStore.subscribe((state, previous) => {
      const workspace = state.activeWorktreeId
      const splitChanged =
        workspace !== null &&
        workspace === previous.activeWorktreeId &&
        state.activeView === 'terminal' &&
        previous.activeView === 'terminal' &&
        Boolean(previous.activeGroupIdByWorktree?.[workspace]) &&
        Boolean(state.activeGroupIdByWorktree?.[workspace]) &&
        state.activeGroupIdByWorktree[workspace] !== previous.activeGroupIdByWorktree[workspace] &&
        state.groupsByWorktree?.[workspace] === previous.groupsByWorktree?.[workspace] &&
        !botThreadPaneHoverIsFocusing()
      if (
        !watch.navigating &&
        ((previous.activeOrcaProfileId != null &&
          state.activeOrcaProfileId !== previous.activeOrcaProfileId) ||
          state.activeView !== previous.activeView ||
          state.activeWorktreeId !== previous.activeWorktreeId ||
          (state.activeWorkspaceKey ?? state.activeWorktreeId) !==
            (previous.activeWorkspaceKey ?? previous.activeWorktreeId) ||
          state.activeWorkspaceExecutionHostId !== previous.activeWorkspaceExecutionHostId ||
          state.activePendingCreationId !== previous.activePendingCreationId ||
          splitChanged)
      ) {
        retire(watch)
      } else if (!watch.navigating) {
        watch.observers?.forEach((observe) => observe(state))
      }
    })
  }
  watch.users++
  let stopped = false
  const linkOpened = (): boolean => botThreadOpenRevision() !== links
  return {
    moved: () => active !== watch || linkOpened(),
    linkOpened,
    navigate: (action) => navigateWithin(watch, action),
    stop: () => {
      if (!stopped) {
        stopped = true
        if (--watch.users === 0) {
          retire(watch)
        }
      }
    }
  }
}

/** Starts watching before async work and hands off to the opener only if navigation still wants it. */
export async function openAfterChatRequest<T>(
  request: () => Promise<T>,
  open: (value: T) => Promise<boolean>
): Promise<boolean> {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  try {
    const value = await request()
    if (intent.moved()) {
      return false
    }
    intent.stop()
    return await open(value)
  } finally {
    intent.stop()
  }
}
