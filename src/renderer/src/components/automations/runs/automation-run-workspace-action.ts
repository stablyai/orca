import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { openExistingStructuredSession } from '@/lib/agent-session/open/open-existing-structured-session'
import { toast } from 'sonner'
import { agentActionSender } from '@/lib/workspace/ownership/owner-agent-action'
import { translate } from '@/i18n/i18n'
import {
  activateAndRevealWorktreeWithOutcome,
  activateAndRevealFolderWorkspaceWithOutcome
} from '@/lib/workspace/activation/worktree-activation'
import { activateWslMovedWorkspace } from '@/lib/workspace/activation/wsl-moved-chat-activation'
import { useAppStore } from '@/store/index'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { activateWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { buildAutomationRunOpenLayout } from './automation-run-pane-layout'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import type { AutomationsPageActionContext } from '../automations-page-action-context'

let cancelPendingReveal: (() => void) | undefined

/** Opens the recorded run session when its host-qualified workspace is alive. */
export function createAutomationRunWorkspaceAction({
  list
}: {
  list: Pick<AutomationsPageActionContext['list'], 'runTargetFor'>
}) {
  function revealRunWorkspace(run: AutomationRun, ownerOpened = false): void {
    const appStore = useAppStore.getState()
    const {
      worktree: runWorktree,
      ownerEnvironmentId,
      expectedPairingRevision,
      terminalTarget,
      paneRebound,
      viewState: runViewState
    } = list.runTargetFor(run)
    const currentLayout = terminalTarget
      ? appStore.terminalLayoutsByTabId[terminalTarget.tabId]
      : null
    if (!run.workspaceId || !runViewState.canOpen) {
      toast.error(runViewState.statusLabel)
      return
    }
    const paneRef = parsePaneKey(run.terminalPaneKey ?? '')
    if (!runWorktree) {
      if (ownerEnvironmentId && paneRef && !paneRebound) {
        const workspaceId = run.workspaceId
        const navigation = () => {
          const state = useAppStore.getState()
          return [
            state.activeWorktreeId,
            state.activeWorkspaceExecutionHostId,
            state.activeModal,
            state.activeWorktreeId
              ? resolveWebSessionVisibleTabId(state, state.activeWorktreeId)
              : null
          ]
        }
        const origin = navigation()
        let cancelled = false
        const cancel = () => {
          cancelled = true
        }
        cancelPendingReveal = cancel
        const current = () =>
          !cancelled &&
          navigation().every((value, index) => value === origin[index]) &&
          list.runTargetFor(run).viewState.canOpen
        const unsubscribe = useAppStore.subscribe(() => {
          if (!current()) {
            cancel()
          }
        })
        void (async () => {
          try {
            if (
              !(await openRunTerminalOnOwner(
                workspaceId,
                ownerEnvironmentId,
                paneRef,
                expectedPairingRevision
              )) ||
              !current()
            ) {
              return
            }
            await appStore.fetchRuntimeEnvironmentRepos(ownerEnvironmentId)
            if (!current()) {
              return
            }
            await appStore.fetchAllWorktrees({
              visibilityOwnerHostId: `runtime:${encodeURIComponent(ownerEnvironmentId)}`
            })
            if (!current()) {
              return
            }
            if (list.runTargetFor(run).worktree) {
              revealRunWorkspace(run, true)
            } else {
              toast.error(workspaceUnavailableMessage())
            }
          } catch {
            if (current()) {
              toast.error(workspaceUnavailableMessage())
            }
          } finally {
            unsubscribe()
            if (cancelPendingReveal === cancel) {
              cancelPendingReveal = undefined
            }
          }
        })()
      }
      return
    }
    // Why: a migrated run keeps its old workspace ID; the resolver already matched the current one.
    const resolvedWorkspaceId = runWorktree.id
    const reveal = (workspaceId = resolvedWorkspaceId) => {
      const options = {
        executionHostId: runWorktree.hostId,
        runtimeEnvironmentId: ownerEnvironmentId,
        providesInitialSurface:
          runViewState.availability === 'terminal' || runViewState.availability === 'chat'
      }
      const scope = parseWorkspaceKey(workspaceId)
      const outcome =
        scope?.type === 'folder' && runViewState.availability !== 'terminal'
          ? activateAndRevealFolderWorkspaceWithOutcome(scope.folderWorkspaceId, options)
          : activateAndRevealWorktreeWithOutcome(workspaceId, options)
      return runViewState.availability === 'workspace'
        ? workspaceNavigationRequested(outcome)
        : 'opened' in outcome
    }
    if (runViewState.availability === 'chat' && run.chatSessionId) {
      const sessionId = run.chatSessionId
      const send =
        !isBotGroupMemberSession(sessionId) &&
        agentActionSender(run.workspaceId, runWorktree.hostId, sessionId)
      if (send) {
        void send({ action: 'view-run', sessionId, environmentId: ownerEnvironmentId })
        return
      }
      void openRunChat(run.workspaceId, run.chatSessionId, ownerEnvironmentId, reveal)
      return
    }
    if (runViewState.availability === 'terminal' && !terminalTarget) {
      // The server finds a pane by leaf alone, so it would open a rebound pane's other terminal.
      if (!ownerEnvironmentId || !paneRef || paneRebound) {
        toast.error(runViewState.statusLabel)
        return
      }
      if (!reveal()) {
        toast.error(workspaceUnavailableMessage())
        return
      }
      // Why: the mirror may not hold the pane yet; the server focuses it when it arrives.
      if (!ownerOpened) {
        void openRunTerminalOnOwner(
          resolvedWorkspaceId,
          ownerEnvironmentId,
          paneRef,
          expectedPairingRevision
        )
      }
      return
    }
    if (terminalTarget && currentLayout) {
      appStore.setTabLayout(
        terminalTarget.tabId,
        buildAutomationRunOpenLayout({ target: terminalTarget, currentLayout })
      )
      if (reveal()) {
        appStore.setActiveTab(terminalTarget.tabId)
        appStore.setActiveTabType('terminal', resolvedWorkspaceId)
        if (!ownerOpened) {
          activateTerminalTabOnOwner(
            resolvedWorkspaceId,
            terminalTarget.tabId,
            terminalTarget.leafId,
            ownerEnvironmentId,
            expectedPairingRevision
          )
        }
        return
      }
    }
    if (!reveal()) {
      toast.error(workspaceUnavailableMessage())
      return
    }
    toast.message(runViewState.statusLabel)
  }
  return (run: AutomationRun): void => {
    cancelPendingReveal?.()
    revealRunWorkspace(run)
  }
}

export async function openRunChat(
  worktreeId: string,
  sessionId: string,
  environmentId: string | null,
  revealWorkspace: (workspaceId: string) => boolean
): Promise<void> {
  const target = environmentId
    ? ({ kind: 'environment', environmentId } as const)
    : ({ kind: 'local' } as const)
  if (isBotGroupMemberSession(sessionId)) {
    await activateAiVaultStructuredSession(
      { structuredSession: { workspaceId: worktreeId, sessionId } },
      undefined,
      target
    )
    return
  }
  try {
    await openExistingStructuredSession(
      { workspaceId: worktreeId, sessionId },
      {
        target,
        initialize: () => {
          if (revealWorkspace(worktreeId)) {
            return true
          }
          toast.error(workspaceUnavailableMessage())
          return false
        },
        present: (outcome, result) => {
          if (result.kind === 'opened') {
            const workspace = result.target.worktreeId
            if (
              !result.tab.inOwnerWindow &&
              useAppStore.getState().activeWorktreeId !== workspace &&
              !activateWslMovedWorkspace(workspace)
            ) {
              revealWorkspace(workspace)
            }
          } else if (result.kind === 'failed' && result.failure.reason === 'workspace-missing') {
            toast.error(workspaceUnavailableMessage())
          } else if (outcome !== 'activated') {
            runChatUnavailable()
          }
        },
        onError: runChatUnavailable
      }
    )
  } catch {
    // The initiating interaction owns error feedback, including when this click joins it.
  }
}

function runChatUnavailable(): void {
  toast.message(
    translate(
      'components.automations.runChatUnavailable',
      'Run chat is unavailable. Showing its workspace; any saved output remains in Run Details.'
    )
  )
}

function workspaceUnavailableMessage(): string {
  return translate(
    'auto.components.automations.AutomationsPage.e1bf9b1512',
    'Workspace is not available.'
  )
}

async function openRunTerminalOnOwner(
  worktreeId: string,
  environmentId: string,
  paneRef: { tabId: string; leafId: string },
  expectedPairingRevision?: number
): Promise<boolean> {
  const opened = await activateWebRuntimeSessionTab({
    worktreeId,
    tabId: paneRef.tabId,
    environmentId,
    leafId: paneRef.leafId,
    expectedPairingRevision,
    expectedCurrentLocalTabId: resolveWebSessionVisibleTabId(useAppStore.getState(), worktreeId)
  })
  if (!opened) {
    toast.error(
      translate('components.automations.runTerminalUnavailable', 'Run terminal is unavailable.')
    )
  }
  return opened
}
