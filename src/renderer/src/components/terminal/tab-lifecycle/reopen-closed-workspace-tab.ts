import { toast } from 'sonner'
import { readWorkspaceHistoryEntry } from '@/store/slices/ui/workspace-navigation-workspace-entry'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { blocksFolderWorkspaceActivation } from '#shared/folder-workspaces/folder-workspace-path-status'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  findLastVisitedLiveWorkspaceId,
  isLiveEntry,
  isViewEntry
} from '@/store/slices/ui/workspace-navigation-history'
import { shownStartPage } from '@/store/slices/ui/start-page-state'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { createClosedTabPicker } from '@/store/slices/tabs/recently-closed-tabs'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { pendingWorkspaceAsks } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { structuredSessionOpenFeedbackText } from '@/lib/agent-session/open/structured-session-open-feedback-text'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ClosedChatTabSnapshot } from '@/store/slices/tabs/recently-closed-chat-tabs'
import type { RecentlyClosedTab } from '@/store/slices/tabs/recently-closed-tab-list'

/** A close or host that never answers must not leave the shortcut dead. */
const PENDING_ASK_WAIT_MS = 5_000
const REOPEN_TURN_LIMIT_MS = 30_000

/** A newer chat open cancels an older one, so presses take turns. */
let reopening: { done: Promise<void>; navigation: { state: AppState } } | undefined

type ReopenRequest = {
  fallback: string | null
  pick?: ReturnType<typeof createClosedTabPicker>
  inPanel: boolean
  skipped: Set<string>
  skippedOrders: Set<number>
  localOnly: Set<string>
  through?: number
  current: () => boolean
  didNavigate: () => void
}

export function reopenClosedWorkspaceTab(activeWorktreeId: string | null): void {
  const state = useAppStore.getState()
  const inPanel = isFloatingWorkspaceId(activeWorktreeId)
  const acrossWorkspaces =
    !inPanel && !isSecondaryAppWindow() && showsThreadListOnly(state.settings)
  const fallback = activeWorktreeId ?? lastWorkspaceInHistory(state)
  if (!fallback && !acrossWorkspaces) {
    return
  }
  // Queued presses follow each other's activations, but yield to navigation made by the user.
  const navigation =
    reopening && !movedOn(reopening.navigation.state, state) ? reopening.navigation : { state }
  const reopen = (): Promise<void> | void => {
    const start = useAppStore.getState()
    if (movedOn(navigation.state, start)) {
      return
    }
    let expired = false
    // A close joins history when main answers. Wait before choosing a workspace, even on queued presses.
    const closing = pendingAsks(
      'close',
      (id) => id === fallback || (acrossWorkspaces && listedWorkspace(start, id))
    )
    const run = (): Promise<void> | void => {
      const now = useAppStore.getState()
      if (expired || movedOn(start, now, true)) {
        return
      }
      navigation.state = now
      return reopenNewest({
        fallback,
        pick: acrossWorkspaces ? createClosedTabPicker() : undefined,
        inPanel,
        skipped: new Set(),
        skippedOrders: new Set(),
        localOnly: new Set(),
        current: () => !expired && !movedOn(navigation.state, useAppStore.getState()),
        didNavigate: () => {
          if (!expired) {
            navigation.state = useAppStore.getState()
          }
        }
      })
    }
    const turn = closing ? closing.then(run) : run()
    if (turn) {
      return withTimeout(turn.catch(logReopenFailure), REOPEN_TURN_LIMIT_MS, undefined).finally(
        () => {
          expired = true
        }
      )
    }
  }
  takeReopenTurn(reopen, navigation)
}

export function reopenPickedClosedTab(worktreeId: string, tab: RecentlyClosedTab): void {
  const navigation = { state: useAppStore.getState() }
  if (tab.kind === 'chat') {
    takeReopenTurn(
      () =>
        withTimeout(
          reopenPickedClosedChat(worktreeId, tab.closed, navigation).catch(logReopenFailure),
          REOPEN_TURN_LIMIT_MS,
          undefined
        ),
      navigation
    )
    return
  }
  takeReopenTurn(() => {
    useAppStore.getState().reopenListedClosedTab(worktreeId, tab)
  }, navigation)
}

/** Keeps the chat listed until it is back or gone. */
async function reopenPickedClosedChat(
  worktreeId: string,
  { sessionId, executionHostId }: ClosedChatTabSnapshot,
  navigation: { state: AppState }
): Promise<void> {
  const { reopenClosedChatTab } = await import('./reopen-closed-chat-tab')
  await pendingAsks('open', (id) => id === worktreeId)
  // Read now: it may have been reopened, or closed again from another place, since the pick.
  const state = useAppStore.getState()
  const chat = state.recentlyClosedChatTabsByWorktree[worktreeId]?.find(
    (entry) => entry.sessionId === sessionId && entry.executionHostId === executionHostId
  )
  if (!chat || findChatTabOnHost(state, worktreeId, sessionId, executionHostId)) {
    return
  }
  const outcome = await reopenClosedChatTab(worktreeId, chat)
  if (outcome === 'gone') {
    toast.error(structuredSessionOpenFeedbackText.gone())
  }
  if (outcome === 'gone' || outcome === 'opened') {
    appStoreActions.dropClosedChatTab(worktreeId, chat)
  }
  if (outcome === 'opened') {
    navigation.state = useAppStore.getState()
  }
}

function takeReopenTurn(reopen: () => Promise<void> | void, navigation: { state: AppState }): void {
  const running = reopening ? reopening.done.then(reopen).catch(logReopenFailure) : reopen()
  if (!running) {
    return
  }
  const done = running.finally(() => {
    if (reopening?.done === done) {
      reopening = undefined
    }
  })
  reopening = { done, navigation }
}

function logReopenFailure(error: unknown): void {
  console.warn('[closed-tab-reopen] reopen failed:', error)
}

function movedOn(before: AppState, after: AppState, waitingForClose = false): boolean {
  if (
    after.activeOrcaProfileId !== before.activeOrcaProfileId ||
    after.activeView !== before.activeView ||
    after.activePendingCreationId !== before.activePendingCreationId
  ) {
    return true
  }
  // The last close itself can land on welcome or the start page.
  if (waitingForClose && before.activeWorktreeId && !after.activeWorktreeId) {
    return false
  }
  return (
    after.activeWorktreeId !== before.activeWorktreeId ||
    after.activeWorkspaceKey !== before.activeWorkspaceKey ||
    after.activeWorkspaceExecutionHostId !== before.activeWorkspaceExecutionHostId ||
    shownStartPage(after.startPages)?.id !== shownStartPage(before.startPages)?.id
  )
}

function listedWorkspace(state: AppState, id: string): boolean {
  return !isFloatingWorkspaceId(id) && isLiveEntry(id, state)
}

/** Closing the last tab lands on welcome or the start page, and keeps the workspace's navigation entry. */
function lastWorkspaceInHistory(state: AppState): string | null {
  const { worktreeNavHistory: history, worktreeNavHistoryIndex: index } = state
  const current = history[index]
  if (typeof current === 'object' && current.kind === 'start-page') {
    return findLastVisitedLiveWorkspaceId(history, index, state)
  }
  return typeof current === 'string' && !isViewEntry(current)
    ? readWorkspaceHistoryEntry(current).worktreeId
    : null
}

/** Undefined when main has nothing left to answer, so the press can act at once. */
function pendingAsks(
  kind: 'open' | 'close',
  includesWorkspace: (id: string) => boolean
): Promise<void> | undefined {
  return pendingWorkspaceAsks(kind, includesWorkspace, PENDING_ASK_WAIT_MS)
}

function revealReopenedWorkspace(request: ReopenRequest, worktreeId: string): void {
  if (
    !request.inPanel &&
    useAppStore.getState().activeWorktreeId !== worktreeId &&
    request.current()
  ) {
    activateAndRevealWorkspace(worktreeId, { navigationIntent: 'user-open' })
    request.didNavigate()
  }
}

function reopenNewest(request: ReopenRequest): Promise<void> | void {
  const { pick, fallback, skipped, localOnly } = request
  // Each miss consumes one stale entry or excludes that workspace for this press.
  while (request.current()) {
    const state = useAppStore.getState()
    const nextWorkspace = pick
      ? (history: AppState['recentlyClosedTabKindsByWorktree']) =>
          pick(
            history,
            (id) => !skipped.has(id) && listedWorkspace(state, id),
            request.skippedOrders
          )
      : undefined
    const worktreeId = nextWorkspace?.(state.recentlyClosedTabKindsByWorktree) ?? fallback
    if (!worktreeId || skipped.has(worktreeId)) {
      return
    }
    const entries = state.recentlyClosedTabKindsByWorktree[worktreeId]
    const index = entries?.findIndex(({ order }) => !request.skippedOrders.has(order)) ?? -1
    const entry = entries?.[index]
    if (!entry && entries?.length) {
      return
    }
    // A late server reply must not consume a close that happened during this press.
    request.through ??= entry?.order ?? 0
    if (entry && entry.order > request.through) {
      return
    }
    // Chats name their own host. Other tabs need a proven workspace owner before we pop anything.
    if (entry?.kind !== 'chat') {
      const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
      const source = parseExecutionHostId(entry?.hostId)
      if (
        owner.kind === 'ambiguous' ||
        (source?.kind === 'runtime'
          ? source.environmentId !== owner.environmentId
          : source && source.id !== getKnownExecutionHostIdForWorktree(state, worktreeId))
      ) {
        if (entry) {
          request.skippedOrders.add(entry.order)
        } else {
          skipped.add(worktreeId)
        }
        continue
      }
      const environmentId = owner.environmentId?.trim()
      const scope = parseWorkspaceKey(worktreeId)
      if (
        scope?.type === 'folder' &&
        blocksFolderWorkspaceActivation(
          state.getFreshFolderWorkspacePathStatus(
            { scope: 'folder-workspace', folderWorkspaceId: scope.folderWorkspaceId },
            { runtimeEnvironmentId: environmentId ?? null }
          )
        )
      ) {
        skipped.add(worktreeId)
        continue
      }
      if (environmentId && !localOnly.has(worktreeId)) {
        return reopenOnServer(request, environmentId, worktreeId, entry?.order)
      }
    }
    if (!entry) {
      return
    }
    const taken = state.reopenClosedTab(worktreeId, nextWorkspace, index)
    if (typeof taken === 'object') {
      return reopenChat(request, worktreeId, taken, entry.order)
    }
    if (taken) {
      revealReopenedWorkspace(request, worktreeId)
      return
    }
  }
}

async function reopenChat(
  request: ReopenRequest,
  worktreeId: string,
  chat: ClosedChatTabSnapshot,
  order: number
): Promise<void> {
  // A previous open takes focus as it lands, which would cancel this chat's open.
  await pendingAsks('open', (id) => id === worktreeId)
  const { reopenClosedChatTab } = await import('./reopen-closed-chat-tab')
  if (!request.current()) {
    return
  }
  const outcome = await reopenClosedChatTab(worktreeId, chat, request.current)
  if (outcome === 'superseded') {
    return
  }
  appStoreActions.takeClosedChatTab(worktreeId, order)
  if (outcome === 'gone') {
    await reopenNewest(request)
  } else if (outcome === 'opened') {
    request.didNavigate()
  }
}

async function reopenOnServer(
  request: ReopenRequest,
  environmentId: string,
  worktreeId: string,
  order: number | undefined
): Promise<void> {
  const { reopenServerClosedTab } =
    await import('@/runtime/web-session-tabs-sync/actions/web-runtime-closed-tab-reopen')
  if (!request.current()) {
    return
  }
  const result = await reopenServerClosedTab(environmentId, worktreeId, request.current)
  if (result === 'reopened') {
    if (order !== undefined) {
      appStoreActions.dropServerClosedTabKinds(worktreeId, 'newest', order)
    }
    revealReopenedWorkspace(request, worktreeId)
    return
  }
  if (result === 'failed') {
    // Keep the failed host's history for retry without trapping every press there.
    request.skipped.add(worktreeId)
  } else {
    // An older server relies on local history. An empty server can still have this window's chats.
    if (result === 'none' && order !== undefined) {
      appStoreActions.dropServerClosedTabKinds(worktreeId, 'all', order)
    }
    request.localOnly.add(worktreeId)
  }
  await reopenNewest(request)
}
