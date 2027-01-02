import { toast } from 'sonner'
import { shallow } from '@/store/shallow'
import { threadSurface } from './thread-surface'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { translate } from '@/i18n/i18n'
import { openAiVaultSessionLazily } from '@/lib/agent-session/open/open-ai-vault-session-lazily'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  isAiVaultAgent,
  isAiVaultSessionResumableContent
} from '#shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeStartupForWorktree } from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { historySessionToStart } from '@/lib/agent-session/resume/history/confirm-old-folder-resume'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import {
  prepareAiVaultSessionForTerminalResume,
  dropDeletedRemoteResumeCwd
} from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { resolveAiVaultSessionLaunchTargetOrNotify } from '@/lib/agent-session/resume/history/ai-vault-session-launch-feedback'
import { findThreadSession } from './find-thread-session'
import { prepareMissingThreadRemoval } from './missing-thread-removal'
import type { SavedThread, useThreadHistory } from './thread-history'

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
  getHistory: () => ReturnType<typeof useThreadHistory>
) {
  const { workspace: worktreeId, host, chat, agent, provider } = row
  const openChat = (session: Parameters<typeof openAiVaultSessionLazily>[0]): Promise<boolean> =>
    openAiVaultSessionLazily(session, {
      current: () => !cancelled(),
      retry: () => openChat(session)
    })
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
  const surface = threadSurface(row.pane, row)
  const status = () => {
    const statuses = useAppStore.getState().agentStatusByPaneKey
    return statuses.get(row.pane) ?? statuses.projection.row(row.pane)?.entry
  }
  const entry = status()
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
    if (session === 'not-found') {
      const remove = prepareMissingThreadRemoval(row, () => {
        const state = useAppStore.getState()
        const current = state.getKnownWorktreeById(worktreeId, host)
        const conversation = state.agentConversationsByPaneKey[row.pane]
        if (
          cancelled() ||
          !current ||
          current.path !== workspace?.path ||
          current.isArchived ||
          current.botOwner ||
          current.orchestrationProvenance ||
          resumeHost(worktreeId, host) !== host ||
          !shallow(surface, threadSurface(row.pane, row)) ||
          entry !== status() ||
          (conversation &&
            (conversation.worktreeId !== worktreeId ||
              conversation.executionHostId !== host ||
              conversation.agent !== agent ||
              conversation.providerSession?.id !== provider)) ||
          (entry &&
            (entry.state !== 'done' ||
              entry.launchAttested ||
              entry.agentType !== agent ||
              entry.providerSession?.id !== provider ||
              (entry.turnStartedAt && entry.turnStartedAt !== row.turn)))
        ) {
          return
        }
        return getHistory()
      })
      offerRemoval(row, remove, confirm, signal)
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
    const allowed = await historySessionToStart(session, confirm, { signal })
    if (!allowed || superseded()) {
      return
    }
    const resume = await prepareAiVaultSessionForTerminalResume(allowed)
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
      commandOverride: isTuiAgent(session.agent)
        ? current.settings?.agentCmdOverrides?.[session.agent]
        : undefined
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
    await launchAiVaultSessionAndReveal(
      { agent: session.agent, worktreeId, ...startup, deferWorkspaceSelection: true },
      undefined,
      () =>
        !cancelled() &&
        !intent.moved() &&
        selectFrontTab(useAppStore.getState())?.id === selectFrontTab(initial)?.id
    )
  } catch (error) {
    if (delegated || !superseded()) {
      throw error
    }
  } finally {
    intent.stop()
  }
}

function offerRemoval(
  row: SavedThread,
  remove: ReturnType<typeof prepareMissingThreadRemoval>,
  confirm: ConfirmationDialogContextValue,
  signal: AbortSignal
) {
  if (!remove) {
    throw new Error(translate('threads.changed', 'The thread changed. Try again.'))
  }
  const label = translate('threads.removeFromSidebar', 'Remove from sidebar')
  const ask = () =>
    confirm({
      title: translate('threads.removeTitle', 'Remove “{{title}}” from the sidebar?', {
        title: row.title
      }),
      description: translate(
        'threads.deleteClosed',
        'This removes the thread from the sidebar. Saved sessions and workspace files are kept.'
      ),
      confirmLabel: label,
      confirmVariant: 'destructive',
      signal
    })
  const onClick = async () => {
    try {
      if ((await remove(ask)) === 'changed') {
        toast.error(translate('threads.changed', 'The thread changed. Try again.'))
      }
    } catch {
      toast.error(translate('threads.deleteError', 'Could not delete the thread.'))
    }
  }
  toast.error(
    translate('threads.noMatchingSession', 'No matching session found in Session History.'),
    { action: { label, onClick } }
  )
}
