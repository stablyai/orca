import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botThreadOpenRevision } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { openBotChatsTab, showBotChatsOpenFailedToast } from '@/components/bots/bot-settings-open'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

const NAVIGATION_KEYS = [
  'workspaceSessionReady',
  'terminalStartupRestorationReady',
  'activeOrcaProfileId',
  'activeView',
  'activeWorktreeId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activePendingCreationId'
] as const

function snapshotNavigation() {
  const state = useAppStore.getState()
  return {
    workspaceSessionReady: state.workspaceSessionReady,
    terminalStartupRestorationReady: state.terminalStartupRestorationReady,
    activeOrcaProfileId: state.activeOrcaProfileId,
    activeView: state.activeView,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceKey: state.activeWorkspaceKey,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    activePendingCreationId: state.activePendingCreationId
  }
}

/**
 * Applies a routed `{ kind: 'chats' }` request while discarding it if the user navigates elsewhere
 * during startup readiness or bot catalog refresh, and surfacing failures if it cannot be applied.
 */
export async function applyRoutedBotChatsOpen(
  request: BotOpenRequest,
  resolveTargetBot: (request: BotOpenRequest) => Promise<Bot | null>,
  isLatestRequest: () => boolean
): Promise<void> {
  const initialLinks = botThreadOpenRevision()
  let previous = snapshotNavigation()
  let navigatedAway = false
  let openingHome = false
  const unsubscribe = subscribeAppStoreKeys(NAVIGATION_KEYS, () => {
    const state = snapshotNavigation()
    const prior = previous
    previous = state
    const readinessTransition =
      (!prior.workspaceSessionReady && state.workspaceSessionReady) ||
      (!prior.terminalStartupRestorationReady && state.terminalStartupRestorationReady)
    if (readinessTransition) {
      return
    }
    const navChanged =
      (prior.activeOrcaProfileId != null &&
        state.activeOrcaProfileId !== prior.activeOrcaProfileId) ||
      state.activeView !== prior.activeView ||
      state.activeWorktreeId !== prior.activeWorktreeId ||
      (state.activeWorkspaceKey ?? state.activeWorktreeId) !==
        (prior.activeWorkspaceKey ?? prior.activeWorktreeId) ||
      state.activeWorkspaceExecutionHostId !== prior.activeWorkspaceExecutionHostId ||
      state.activePendingCreationId !== prior.activePendingCreationId
    if (!navChanged) {
      return
    }
    if (
      openingHome &&
      state.activeWorktreeId === request.homeWorkspaceKey &&
      (state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) === request.hostId &&
      !(prior.activeView === 'terminal' && state.activeView !== 'terminal')
    ) {
      return
    }
    navigatedAway = true
  })
  let preOpenIntent: ReturnType<typeof watchChatOpenIntent> | null = null
  const isCurrent = (): boolean =>
    !navigatedAway &&
    isLatestRequest() &&
    botThreadOpenRevision() === initialLinks &&
    preOpenIntent?.moved() !== true
  try {
    const ready = await waitForWorkspaceSessionReady()
    if (!isCurrent()) {
      return
    }
    preOpenIntent = watchChatOpenIntent()
    const bot = ready ? await resolveTargetBot(request) : null
    if (!isCurrent()) {
      return
    }
    preOpenIntent.stop()
    preOpenIntent = null
    if (!bot || folderWorkspaceKey(bot.folderWorkspaceId) !== request.homeWorkspaceKey) {
      showBotChatsOpenFailedToast()
      return
    }
    openingHome = true
    await runFromOwnerRouting(() =>
      openBotChatsTab(bot, undefined, { current: isCurrent, reportFailure: true })
    )
  } finally {
    preOpenIntent?.stop()
    unsubscribe()
  }
}
