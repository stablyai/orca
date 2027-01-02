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
import type { AppState } from '@/store/types'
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

type AutomationRunTarget = ReturnType<AutomationsPageActionContext['list']['runTargetFor']>
type PaneRef = { tabId: string; leafId: string }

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
        void openOnOwnerThenReveal(run, {
          appStore,
          workspaceId: run.workspaceId,
          ownerEnvironmentId,
          paneRef,
          expectedPairingRevision,
          pending: watchPendingRunReveal(() => list.runTargetFor(run).viewState.canOpen)
        })
      }
      return
    }
    // Why: a migrated run keeps its old workspace ID; the resolver already matched the current one.
    const resolvedWorkspaceId = runWorktree.id
    const reveal = (workspaceId = resolvedWorkspaceId) =>
      revealWorkspaceOfRun(
        workspaceId,
        runWorktree.hostId,
        ownerEnvironmentId,
        runViewState.availability
      )
    if (runViewState.availability === 'chat' && run.chatSessionId) {
      showRunChat(
        run.workspaceId,
        run.chatSessionId,
        runWorktree.hostId,
        ownerEnvironmentId,
        reveal
      )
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

  /** The workspace is not listed here yet: the server opens the run, then its workspaces are fetched. */
  async function openOnOwnerThenReveal(
    run: AutomationRun,
    {
      appStore,
      workspaceId,
      ownerEnvironmentId,
      paneRef,
      expectedPairingRevision,
      pending
    }: {
      appStore: AppState
      workspaceId: string
      ownerEnvironmentId: string
      paneRef: PaneRef
      expectedPairingRevision: number | undefined
      pending: ReturnType<typeof watchPendingRunReveal>
    }
  ): Promise<void> {
    try {
      const opened = await openRunTerminalOnOwner(
        workspaceId,
        ownerEnvironmentId,
        paneRef,
        expectedPairingRevision
      )
      if (!opened || !pending.isCurrent()) {
        return
      }
      await appStore.fetchRuntimeEnvironmentRepos(ownerEnvironmentId)
      if (!pending.isCurrent()) {
        return
      }
      await appStore.fetchAllWorktrees({
        visibilityOwnerHostId: `runtime:${encodeURIComponent(ownerEnvironmentId)}`
      })
      if (!pending.isCurrent()) {
        return
      }
      if (list.runTargetFor(run).worktree) {
        revealRunWorkspace(run, true)
      } else {
        toast.error(workspaceUnavailableMessage())
      }
    } catch {
      if (pending.isCurrent()) {
        toast.error(workspaceUnavailableMessage())
      }
    } finally {
      pending.stop()
    }
  }

  return (run: AutomationRun): void => {
    cancelPendingReveal?.()
    revealRunWorkspace(run)
  }
}

function shownPlace() {
  const state = useAppStore.getState()
  return [
    state.activeWorktreeId,
    state.activeWorkspaceExecutionHostId,
    state.activeModal,
    state.activeWorktreeId ? resolveWebSessionVisibleTabId(state, state.activeWorktreeId) : null
  ]
}

/** A reveal that waits for its server stays current until the user goes elsewhere or opens another run. */
function watchPendingRunReveal(canStillOpen: () => boolean) {
  const origin = shownPlace()
  let cancelled = false
  const cancel = () => {
    cancelled = true
  }
  cancelPendingReveal = cancel
  const isCurrent = () =>
    !cancelled && shownPlace().every((value, index) => value === origin[index]) && canStillOpen()
  const unsubscribe = useAppStore.subscribe(() => {
    if (!isCurrent()) {
      cancel()
    }
  })
  const stop = () => {
    unsubscribe()
    if (cancelPendingReveal === cancel) {
      cancelPendingReveal = undefined
    }
  }
  return { isCurrent, stop }
}

/** True when the workspace is on screen; a run without a surface of its own only has to get there. */
function revealWorkspaceOfRun(
  workspaceId: string,
  executionHostId: NonNullable<AutomationRunTarget['worktree']>['hostId'],
  runtimeEnvironmentId: string | null,
  availability: AutomationRunTarget['viewState']['availability']
): boolean {
  const options = {
    executionHostId,
    runtimeEnvironmentId,
    providesInitialSurface: availability === 'terminal' || availability === 'chat'
  }
  const scope = parseWorkspaceKey(workspaceId)
  const outcome =
    scope?.type === 'folder' && availability !== 'terminal'
      ? activateAndRevealFolderWorkspaceWithOutcome(scope.folderWorkspaceId, options)
      : activateAndRevealWorktreeWithOutcome(workspaceId, options)
  return availability === 'workspace' ? workspaceNavigationRequested(outcome) : 'opened' in outcome
}

function showRunChat(
  workspaceId: string,
  sessionId: string,
  hostId: NonNullable<AutomationRunTarget['worktree']>['hostId'],
  environmentId: string | null,
  reveal: (workspaceId: string) => boolean
): void {
  const sendToOwnerWindow =
    !isBotGroupMemberSession(sessionId) && agentActionSender(workspaceId, hostId, sessionId)
  if (sendToOwnerWindow) {
    void sendToOwnerWindow({ action: 'view-run', sessionId, environmentId })
    return
  }
  void openRunChat(workspaceId, sessionId, environmentId, reveal)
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
  paneRef: PaneRef,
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
