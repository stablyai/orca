import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { translate } from '@/i18n/i18n'
import { openAiVaultSessionLazily } from '@/lib/agent-session/open/open-ai-vault-session-lazily'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import {
  aiVaultHistoryAgents,
  isAiVaultAgent,
  isAiVaultSessionResumableContent
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeStartupForWorktree } from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import {
  prepareAiVaultSessionForTerminalResume,
  dropDeletedRemoteResumeCwd
} from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { resolveAiVaultSessionLaunchTargetOrNotify } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { SavedThread } from './thread-history'

function resumeHost(workspaceId: string, hostId?: SavedThread['host']) {
  const route = resolveOwner(useAppStore.getState(), { workspaceId, hostId })
  if (route.kind !== 'resolved') {
    return null
  }
  const { endpoint, at } = route.owner
  return endpoint.kind === 'environment' ? toRuntimeExecutionHostId(endpoint.environmentId) : at
}

export async function reopenThread(row: SavedThread, cancelled: () => boolean) {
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
    const agents = aiVaultHistoryAgents(agent)
    const result = await window.api.aiVault.listSessions({
      executionHostScope: host,
      unlimited: true,
      wake: true,
      requestToken: createNonSecureContextUuid()
    })
    if (superseded() || result.cancelled) {
      return
    }
    const matches = result.sessions.filter(
      (s) =>
        s.executionHostId === host &&
        !s.subagent &&
        (!s.structuredSession || s.structuredSession.workspaceId === worktreeId) &&
        agents.includes(s.agent) &&
        s.sessionId === provider
    )
    const session = matches.length === 1 ? matches[0] : undefined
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
    await launchAiVaultSessionAndReveal(
      { agent: session.agent, worktreeId, ...startup, deferWorkspaceSelection: true },
      undefined,
      () => !cancelled() && !intent.moved()
    )
  } catch (error) {
    if (delegated || !superseded()) {
      throw error
    }
  } finally {
    intent.stop()
  }
}
