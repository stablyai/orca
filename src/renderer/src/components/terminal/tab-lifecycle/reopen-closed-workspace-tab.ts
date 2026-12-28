import {
  findLastVisitedLiveWorkspaceId,
  isViewEntry
} from '@/store/slices/ui/workspace-navigation-history'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { structuredSessionOpenFeedbackText } from '@/lib/agent-session/open/structured-session-open-feedback-text'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { afterPendingWorkspaceAsks } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { ClosedChatTabSnapshot } from '@/store/slices/tabs/recently-closed-chat-tabs'
import type { RecentlyClosedTab } from '@/store/slices/tabs/recently-closed-tab-list'

/** A close or host that never answers must not leave the shortcut dead. */
const PENDING_ASK_WAIT_MS = 5_000
const REOPEN_TURN_LIMIT_MS = 30_000

/** Set while a press waits on a host. A newer chat open cancels an older one, so presses take turns. */
let reopening: Promise<void> | undefined

export function reopenClosedWorkspaceTab(activeWorktreeId: string | null): void {
  const state = useAppStore.getState()
  const worktreeId = activeWorktreeId ?? lastWorkspaceInHistory(state)
  if (!worktreeId) {
    return
  }
  // The floating workspace reopens in its panel and never takes over the window.
  const inWindow = !activeWorktreeId || activeWorktreeId === state.activeWorktreeId
  const reveal = (): void => {
    // Read now: a close this press waited for may have emptied the workspace since.
    const current = useAppStore.getState()
    // A workspace the user began creating during the wait keeps the window.
    const startedCreation = current.activePendingCreationId !== state.activePendingCreationId
    if (inWindow && !current.activeWorktreeId && !startedCreation) {
      // Same activation as history replay: entries may be folder workspace keys, and this is a user open.
      activateAndRevealWorkspace(worktreeId, { navigationIntent: 'user-open' })
    }
  }
  const reopen = (): Promise<void> | void => {
    // A tab joins the closed list once main answers its close.
    const closing = pendingAsks(worktreeId, 'close')
    return closing
      ? closing.then(() => reopenNewest(worktreeId, reveal))
      : reopenNewest(worktreeId, reveal)
  }
  takeReopenTurn(reopen)
}

export function reopenPickedClosedTab(worktreeId: string, tab: RecentlyClosedTab): void {
  if (tab.kind === 'chat') {
    reopenPickedClosedChat(worktreeId, tab.closed.sessionId)
    return
  }
  takeReopenTurn(() => {
    useAppStore.getState().reopenListedClosedTab(worktreeId, tab)
  })
}

/** Keeps the chat listed until it is back or gone. */
function reopenPickedClosedChat(worktreeId: string, sessionId: string): void {
  takeReopenTurn(async () => {
    await pendingAsks(worktreeId, 'open')
    // Read now: it may have been reopened, or closed again from another place, since the pick.
    const state = useAppStore.getState()
    const chat = state.recentlyClosedChatTabsByWorktree[worktreeId]?.find(
      (entry) => entry.sessionId === sessionId
    )
    const isOpen = state.unifiedTabsByWorktree[worktreeId]?.some(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
    )
    if (!chat || isOpen) {
      return
    }
    const { reopenClosedChatTab } = await import('./reopen-closed-chat-tab')
    const outcome = await reopenClosedChatTab(worktreeId, chat)
    if (outcome === 'gone') {
      toast.error(structuredSessionOpenFeedbackText.gone())
    }
    if (outcome === 'gone' || outcome === 'opened') {
      useAppStore.getState().dropClosedChatTab(worktreeId, sessionId)
    }
  })
}

function takeReopenTurn(reopen: () => Promise<void> | void): void {
  const running = reopening ? reopening.then(reopen) : reopen()
  if (!running) {
    return
  }
  const settled = withTimeout(
    running.catch((error: unknown) => console.warn('[closed-tab-reopen] reopen failed:', error)),
    REOPEN_TURN_LIMIT_MS,
    undefined
  ).finally(() => {
    if (reopening === settled) {
      reopening = undefined
    }
  })
  reopening = settled
}

/** Closing the last tab lands on welcome or the start page, and keeps the workspace's navigation entry. */
function lastWorkspaceInHistory(state: AppState): string | null {
  const { worktreeNavHistory: history, worktreeNavHistoryIndex: index } = state
  const current = history[index]
  // The start page records its own visit on top of the workspace that was left.
  if (typeof current === 'object' && current.kind === 'start-page') {
    return findLastVisitedLiveWorkspaceId(history, index, state)
  }
  return typeof current === 'string' && !isViewEntry(current) ? current : null
}

/** Undefined when main has nothing left to answer, so the press can act at once. */
function pendingAsks(worktreeId: string, kind: 'open' | 'close'): Promise<void> | undefined {
  let answered = false
  const asks = new Promise<void>((resolve) =>
    afterPendingWorkspaceAsks(worktreeId, kind, () => {
      answered = true
      resolve()
    })
  )
  return answered ? undefined : withTimeout(asks, PENDING_ASK_WAIT_MS, undefined)
}

function reopenNewest(worktreeId: string, reveal: () => void): Promise<void> | void {
  const state = useAppStore.getState()
  // A server workspace's closed tabs are its main's to reopen; its closed chats are this window's.
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
  const environmentId = owner?.kind === 'resolved' ? owner.environmentId?.trim() : undefined
  if (environmentId) {
    return takeServerClosedTab(environmentId, worktreeId).then((taken) =>
      showReopened(worktreeId, taken, reveal)
    )
  }
  return showReopened(worktreeId, state.reopenClosedTab(worktreeId), reveal)
}

function showReopened(
  worktreeId: string,
  taken: boolean | ClosedChatTabSnapshot,
  reveal: () => void
): Promise<void> | void {
  if (typeof taken === 'object') {
    // Opening a chat shows its workspace itself, once its host answers.
    return reopenChat(worktreeId, taken, reveal)
  }
  if (taken) {
    reveal()
  }
}

async function reopenChat(
  worktreeId: string,
  chat: ClosedChatTabSnapshot,
  reveal: () => void
): Promise<void> {
  // A tab the previous press reopened takes focus as it lands, which would cancel this chat's open.
  await pendingAsks(worktreeId, 'open')
  const { reopenClosedChatTab } = await import('./reopen-closed-chat-tab')
  const outcome = await reopenClosedChatTab(worktreeId, chat)
  if (outcome === 'gone') {
    await reopenNewest(worktreeId, reveal)
  } else if (outcome === 'superseded') {
    useAppStore.getState().recordClosedChatTab(worktreeId, chat)
  }
}

/** This window saw its own closes on the server workspace too, so its list says when a chat is newest. */
async function takeServerClosedTab(
  environmentId: string,
  worktreeId: string
): Promise<boolean | ClosedChatTabSnapshot> {
  const state = useAppStore.getState()
  const newest = state.takeClosedChatTab(worktreeId)
  if (newest) {
    return newest
  }
  const { reopenServerClosedTab } =
    await import('@/runtime/web-session-tabs-sync/actions/web-runtime-closed-tab-reopen')
  const reopened = await reopenServerClosedTab(environmentId, worktreeId)
  if (reopened === 'unsupported') {
    return state.reopenClosedTab(worktreeId)
  }
  if (reopened === 'reopened') {
    state.dropServerClosedTabKinds(worktreeId, 'newest')
    return true
  }
  if (reopened === 'failed') {
    return false
  }
  // The server has nothing left, so only this window's older chats remain.
  state.dropServerClosedTabKinds(worktreeId, 'all')
  return state.takeClosedChatTab(worktreeId) ?? false
}
