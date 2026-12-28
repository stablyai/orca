import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import { toast } from 'sonner'
import { buildAgentSessionForkPrompt } from '../../../../../shared/agent-session/conversation-context/agent-session-fork-context'
import { readTerminalContextText } from '@/lib/agent-session/context/terminal-context-text'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import {
  createForkWorktree,
  forkCreationHostId,
  forkableWorktreeBranch
} from '@/lib/workspace/creation/fork-worktree'
import { dispatchCreatedWorkspaceAgentLaunch } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'
import { useAppStore } from '@/store/index'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { TUI_AGENT_CONFIG } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { getForkAgentLaunchPlatform } from './terminal-agent-session-fork-launch-platform'
import { copyForkContext, launchSessionForkInWindow } from './terminal-agent-session-fork-launch'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

type ForkAgentSessionFromPaneArgs = {
  pane: ManagedPane
  tabId: string
  worktreeId: string
  groupId: string | null
}

export type PreparedAgentSessionFork = {
  prompt: string
  agent: TuiAgent | null
  worktreeId: string
  focusSource: () => void
}

function resolveTuiAgent(value: string | null | undefined): TuiAgent | null {
  return value && Object.hasOwn(TUI_AGENT_CONFIG, value) ? (value as TuiAgent) : null
}

export function prepareAgentSessionForkFromPane({
  pane,
  tabId,
  worktreeId
}: ForkAgentSessionFromPaneArgs): PreparedAgentSessionFork | null {
  const paneKey = makePaneKey(tabId, pane.leafId)
  const state = useAppStore.getState()
  const sourceAgent = resolveTuiAgent(state.agentStatusByPaneKey.get(paneKey)?.agentType)
  const tabAgent = resolveTuiAgent(
    state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.launchAgent
  )
  const agent = sourceAgent ?? tabAgent
  // This forks context, not the process; xterm capture works for both local and SSH panes.
  const prompt = buildAgentSessionForkPrompt({
    capturedText: readTerminalContextText(pane.terminal),
    sourceLabel: paneKey,
    agentLabel: agent
  })

  if (!prompt) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.agent.session.fork.046e8d853c',
        'No terminal context to fork'
      )
    )
    pane.terminal.focus()
    return null
  }

  return {
    prompt,
    agent,
    worktreeId,
    focusSource: () => pane.terminal.focus()
  }
}

export async function copyAgentSessionForkContext(
  fork: PreparedAgentSessionFork
): Promise<boolean> {
  return copyForkContext(fork.prompt, fork.focusSource)
}

/** Creates a fork worktree from the source branch and starts its agent with the captured context. */
export async function startAgentSessionFork(fork: PreparedAgentSessionFork): Promise<boolean> {
  refreshGitBashBeforeCreate()
  const store = useAppStore.getState()
  const creationHostId = forkCreationHostId(store, fork.worktreeId)
  const sourceWorktree =
    store.getKnownWorktreeById(fork.worktreeId, creationHostId) ??
    store.getKnownWorktreeById(fork.worktreeId)
  if (!sourceWorktree) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.agent.session.fork.f867385bb5',
        'Could not find the source workspace for this fork.'
      )
    )
    return false
  }
  const sourceRepo = findRepoOfTwinSafeWorktree(store.repos, {
    ...sourceWorktree,
    hostId: sourceWorktree.hostId ?? creationHostId
  })
  const sourceProjectRuntime =
    sourceRepo &&
    getLocalProjectExecutionRuntimeContext(store, fork.worktreeId, undefined, undefined, {
      worktree: sourceWorktree,
      repo: sourceRepo
    })
  const sourceBranch = forkableWorktreeBranch(sourceWorktree, sourceRepo, fork.worktreeId)
  if (!sourceBranch) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.agent.session.fork.38e41edc6e',
        'This workspace cannot be forked into a git worktree.'
      )
    )
    return false
  }
  let created: Awaited<ReturnType<typeof createForkWorktree>>
  try {
    created = await createForkWorktree({
      sourceWorktreeId: fork.worktreeId,
      executionHostId: creationHostId,
      repoId: sourceWorktree.repoId,
      sourceName: sourceWorktree.displayName || sourceBranch,
      sourceDisplayName: sourceWorktree.displayName,
      baseBranch: sourceBranch,
      agent: fork.agent ?? undefined,
      source: 'terminal_context_menu'
    })
  } catch (error) {
    toast.error(
      readIpcErrorDetail(error) ??
        translate(
          'auto.components.terminal.pane.terminal.agent.session.fork.fd3d12a1e1',
          'Failed to create fork workspace.'
        )
    )
    return false
  }
  if (!created) {
    return false
  }
  const forkWorktreeId = created.worktree.id
  if (created.otherOwner) {
    if (!fork.agent) {
      return copyAgentSessionForkContext(fork)
    }
    const launchPlatform = getForkAgentLaunchPlatform({
      repo: sourceRepo,
      worktreePath: created.worktree.path,
      projectRuntime: sourceProjectRuntime
    })
    const dispatched = await dispatchCreatedWorkspaceAgentLaunch({
      requestId: createNonSecureContextUuid(),
      target: created.otherOwner,
      recoverablePrompt: fork.prompt,
      payload: {
        kind: 'session-fork',
        repoId: sourceWorktree.repoId,
        agent: fork.agent,
        prompt: fork.prompt,
        ...(launchPlatform ? { launchPlatform } : {})
      }
    })
    return dispatched.ok
  }

  if (!fork.agent) {
    activateAndRevealWorktree(forkWorktreeId, {
      sidebarRevealBehavior: 'auto',
      ...(creationHostId ? { executionHostId: creationHostId } : {})
    })
    return copyAgentSessionForkContext(fork)
  }
  const launchPlatform = getForkAgentLaunchPlatform({
    repo: sourceRepo,
    worktreePath: created.worktree.path,
    projectRuntime: sourceProjectRuntime
  })
  return await launchSessionForkInWindow({
    requestId: createNonSecureContextUuid(),
    worktreeId: forkWorktreeId,
    ...(creationHostId ? { executionHostId: creationHostId } : {}),
    agent: fork.agent,
    prompt: fork.prompt,
    launchPlatform,
    activate: true,
    focusSource: fork.focusSource
  }).completion
}
