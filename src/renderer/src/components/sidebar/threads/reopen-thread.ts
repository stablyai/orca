import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { translate } from '@/i18n/i18n'
import { openAiVaultSessionLazily } from '@/lib/agent-session/open/open-ai-vault-session-lazily'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { watchChatOpenPickFence } from '@/lib/agent-session/open/chat-open-still-wanted'
import {
  isDrawnTabHeld,
  onDrawnTabsRedraw
} from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import {
  isAiVaultAgent,
  isAiVaultSessionResumableContent
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeStartupForWorktree } from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import {
  prepareAiVaultSessionForTerminalResume,
  dropDeletedRemoteResumeCwd
} from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { resolveAiVaultSessionLaunchTargetOrNotify } from '@/lib/agent-session/resume/history/ai-vault-session-launch-feedback'
import { findThreadSession } from './find-thread-session'
import type { SavedThread } from './thread-history'

export type PendingThreadOpen = {
  key: string
  onOpened?: () => void
  canJoin: () => boolean
}

// Local terminal resumes draw optimistically. A refusal removes the tab before releasing its hold.
async function terminalAccepted(workspace: string, tabId: string, signal: AbortSignal) {
  if (!signal.aborted && isDrawnTabHeld(workspace, tabId)) {
    await new Promise<void>((resolve) => {
      const stop = onDrawnTabsRedraw(() => {
        if (!isDrawnTabHeld(workspace, tabId)) {
          finish()
        }
      })
      function finish() {
        stop()
        signal.removeEventListener('abort', finish)
        resolve()
      }
      signal.addEventListener('abort', finish)
    })
  }
  return (
    !signal.aborted &&
    useAppStore.getState().tabsByWorktree[workspace]?.some((tab) => tab.id === tabId)
  )
}

function resumeHost(workspaceId: string, hostId?: SavedThread['host']) {
  const route = resolveOwner(useAppStore.getState(), { workspaceId, hostId })
  if (route.kind !== 'resolved') {
    return null
  }
  const { endpoint, at } = route.owner
  return endpoint.kind === 'environment' ? toRuntimeExecutionHostId(endpoint.environmentId) : at
}

export async function reopenThread(
  row: SavedThread,
  cancelled: () => boolean,
  signal: AbortSignal,
  confirm: ConfirmationDialogContextValue,
  request: PendingThreadOpen
) {
  const { workspace: worktreeId, host, chat, agent, provider } = row
  const opened = () => {
    if (!cancelled()) {
      request.onOpened?.()
    }
  }
  const openChat = async (
    session: Parameters<typeof openAiVaultSessionLazily>[0]
  ): Promise<void> => {
    if (cancelled() || !session.structuredSession) {
      return
    }
    const { workspaceId, sessionId } = session.structuredSession
    let picks: ReturnType<typeof watchChatOpenPickFence> | undefined
    try {
      const success = await openAiVaultSessionLazily(session, {
        current: () => !cancelled(),
        onIntent: (current) => {
          picks?.stop()
          const fence = watchChatOpenPickFence({ worktreeId: workspaceId, sessionId })
          picks = fence
          request.canJoin = () => current() && fence.stillWanted()
        },
        retry: () => openChat(session)
      })
      if (success) {
        opened()
      }
    } finally {
      picks?.stop()
    }
  }
  if (chat) {
    await openChat({
      structuredSession: { sessionId: chat, workspaceId: worktreeId },
      executionHostId: host
    })
    return
  }
  if (!provider || !isAiVaultAgent(agent)) {
    throw new Error(
      translate('threads.noResume', 'This terminal agent did not provide a resumable conversation.')
    )
  }
  const initial = useAppStore.getState()
  const intent = watchChatOpenIntent()
  let delegated = false
  const superseded = () => {
    const current = useAppStore.getState()
    return (
      cancelled() ||
      intent.moved() ||
      current.activeTabId !== initial.activeTabId ||
      selectFrontTab(current)?.id !== selectFrontTab(initial)?.id
    )
  }
  request.canJoin = () => !superseded()
  try {
    const workspace = initial.getKnownWorktreeById(worktreeId, host)
    const session = workspace
      ? await findThreadSession(
          row,
          agent,
          provider,
          workspace.path,
          host === 'local' && initial.settings?.aiVaultSearch?.enabled === true,
          signal,
          superseded,
          () =>
            confirm({
              title: translate('threads.findOlder', 'Search all session history?'),
              description: translate(
                'threads.findOlderDescription',
                'This thread was not in recent results. Searching all sessions on its host may take a while.'
              ),
              confirmLabel: translate('threads.findAll', 'Search all sessions'),
              signal
            })
        )
      : undefined
    if (superseded() || session === null) {
      return
    }
    if (!session || !isAiVaultSessionResumableContent(session)) {
      throw new Error(
        translate('threads.missing', 'This conversation is unavailable in Session History.')
      )
    }
    if (session.structuredSession) {
      // The structured opener takes over the intent and reports its own failures.
      delegated = true
      await openChat(session)
      return
    }
    const resolveTarget = () => {
      const state = useAppStore.getState()
      const dispatchHost = resumeHost(worktreeId, host)
      const scope = parseWorkspaceKey(worktreeId)
      const folder =
        scope?.type === 'folder'
          ? selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, host)
          : undefined
      const workspace = state.getKnownWorktreeById(worktreeId, host)
      if (
        dispatchHost !== host ||
        (scope?.type === 'folder' && !folder) ||
        !workspace ||
        workspace.isArchived ||
        workspace.botOwner ||
        workspace.orchestrationProvenance
      ) {
        throw new Error(
          translate(
            'threads.unavailable',
            'That workspace is unavailable. Choose another workspace.'
          )
        )
      }
      const targetState = folder
        ? { ...state, folderWorkspaces: [{ ...folder, executionHostId: host }] }
        : { ...state, worktreesByRepo: { [workspace.repoId]: [{ ...workspace, hostId: host }] } }
      const target = resolveAiVaultSessionLaunchTargetOrNotify({
        sessionFilePath: session.filePath,
        sessionExecutionHostId: host,
        activeWorktreeId: state.activeWorktreeId,
        targetWorktreeId: worktreeId,
        targetState
      })
      return target ? targetState : null
    }
    if (!resolveTarget()) {
      return
    }
    const resume = await prepareAiVaultSessionForTerminalResume(session)
    if (superseded()) {
      return
    }
    const prepared = await dropDeletedRemoteResumeCwd(resume)
    const current = superseded() ? null : resolveTarget()
    if (!current) {
      return
    }
    const startup = buildAiVaultResumeStartupForWorktree({
      state: current,
      worktreeId,
      session: prepared,
      commandOverride: current.settings?.agentCmdOverrides?.[session.agent]
    })
    // Terminal creation dispatches by ID. Select the saved copy only when the default route differs.
    if (resumeHost(worktreeId) !== host) {
      const activated = intent.navigate(() =>
        activateAndRevealWorkspace(worktreeId, {
          executionHostId: host,
          providesInitialSurface: true,
          revealInSidebar: false,
          clearSidebarFilters: false
        })
      )
      if (activated === false || cancelled() || resumeHost(worktreeId) !== host) {
        throw new Error(translate('threads.moved', 'Workspace host changed. Try again.'))
      }
    }
    // Dispatch can change the selection itself. A second click must not launch a second terminal.
    request.canJoin = () => !cancelled()
    // Both a failed remote launch and a successful remote launch return a null local tab ID.
    let failed = false
    const tabId = await launchAiVaultSessionAndReveal(
      { agent: session.agent, worktreeId, ...startup, deferWorkspaceSelection: true },
      (message) => {
        failed = true
        return message
      },
      () =>
        !cancelled() &&
        !intent.moved() &&
        selectFrontTab(useAppStore.getState())?.id === selectFrontTab(initial)?.id
    )
    if (!failed && (tabId === null || (await terminalAccepted(worktreeId, tabId, signal)))) {
      opened()
    }
  } catch (error) {
    if (delegated || !superseded()) {
      throw error
    }
  } finally {
    intent.stop()
  }
}
