import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import { toast } from 'sonner'
import { buildAgentSessionForkPrompt } from '../../../../../shared/agent-session/conversation-context/agent-session-fork-context'
import { readTerminalContextText } from '@/lib/agent-session/context/terminal-context-text'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import {
  dispatchCreatedWorkspaceAgentLaunch,
  resolveCreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { TUI_AGENT_CONFIG } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { getForkAgentLaunchPlatform } from './terminal-agent-session-fork-launch-platform'
import { copyForkContext, launchSessionForkInWindow } from './terminal-agent-session-fork-launch'
import { slugifyForWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { confirmWorkspaceSetupDecision } from '@/lib/workspace/creation/setup/workspace-setup-trust'
import { pickCheckedSetupApproval } from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { tryRuntimeTargetForWorktreeOwner } from '@/store/slices/worktrees/listing/worktree-owner-target'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'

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

function buildForkWorkspaceName(sourceName: string): string {
  return slugifyForWorkspaceName(`${sourceName}-fork`) || 'session-fork'
}

function resolveTuiAgent(value: string | null | undefined): TuiAgent | null {
  return value && Object.hasOwn(TUI_AGENT_CONFIG, value) ? (value as TuiAgent) : null
}

function formatParentSessionAddress(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const parsed = parseOrcaSessionAddress(value)
  return parsed
    ? formatOrcaSessionAddress(parsed)
    : isOrcaSessionId(value)
      ? formatOrcaSessionAddress(value)
      : null
}

function getUsableForkBase(
  worktree:
    | { branch?: string | null; isArchived?: boolean; isBare?: boolean; repoId?: string }
    | null
    | undefined,
  repo: { kind?: string } | null | undefined,
  worktreeId: string
): string | null {
  const branch = worktree?.branch?.trim()
  if (
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    !branch ||
    worktree?.isArchived ||
    worktree?.isBare ||
    !repo ||
    repo.kind === 'folder'
  ) {
    return null
  }
  return branch
}

export async function prepareAgentSessionForkFromPane({
  pane,
  tabId,
  worktreeId
}: ForkAgentSessionFromPaneArgs): Promise<PreparedAgentSessionFork | null> {
  const paneKey = makePaneKey(tabId, pane.leafId)
  const state = useAppStore.getState()
  const sourceStatus = state.agentStatusByPaneKey.get(paneKey)
  const sourceAgent = resolveTuiAgent(sourceStatus?.agentType)
  const tabAgent = resolveTuiAgent(
    state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.launchAgent
  )
  const agent = sourceAgent ?? tabAgent
  let parentSessionId = sourceStatus?.orcaSessionId
  let parentProviderSession = sourceStatus?.providerSession
    ? `${sourceStatus.providerSession.key}=${sourceStatus.providerSession.id}`
    : undefined
  if (parentSessionId === null && sourceStatus?.providerSession) {
    const target = tryRuntimeTargetForWorktreeOwner(useAppStore.getState(), worktreeId)
    if (target) {
      try {
        const resolved = await callRuntimeRpc(target, 'terminal.agentId', {
          paneKey: toHostSessionPaneKey(paneKey),
          worktreeId
        })
        const currentState = useAppStore.getState()
        const current = currentState.agentStatusByPaneKey.get(paneKey)
        const sleeping = currentState.sleepingAgentSessionsByPaneKey[paneKey]
        const providerUnchanged = agentProviderSessionsEqual(
          sourceStatus.agentType,
          sourceStatus.providerSession,
          current?.providerSession ?? sleeping?.providerSession
        )
        if (providerUnchanged) {
          parentSessionId = resolved.orcaSessionId
          parentProviderSession = `${sourceStatus.providerSession.key}=${sourceStatus.providerSession.id}`
        } else {
          parentSessionId = undefined
          parentProviderSession = undefined
        }
      } catch {
        // Identity lookup is best effort; the captured context remains forkable.
      }
    }
  }
  const currentState = useAppStore.getState()
  const currentStatus = currentState.agentStatusByPaneKey.get(paneKey)
  const sleeping = currentState.sleepingAgentSessionsByPaneKey[paneKey]
  const sessionUnchanged = agentProviderSessionsEqual(
    sourceStatus?.agentType,
    sourceStatus?.providerSession,
    currentStatus?.providerSession ?? sleeping?.providerSession
  )
  // This forks context, not the process; xterm capture works for both local and SSH panes.
  const prompt = buildAgentSessionForkPrompt({
    capturedText: readTerminalContextText(pane.terminal),
    sourceLabel: paneKey,
    agentLabel: agent,
    parentSessionId: sessionUnchanged ? formatParentSessionAddress(parentSessionId) : null,
    parentProviderSession: sessionUnchanged ? parentProviderSession : undefined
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

/** The transport that owns the source: its server, else where this app reaches it (local or SSH). */
function forkCreationHostId(
  state: Parameters<typeof resolveOwner>[0],
  worktreeId: string
): ExecutionHostId | undefined {
  const owner = resolveOwner(state, { workspaceId: worktreeId })
  if (owner.kind !== 'resolved') {
    return undefined
  }
  const { endpoint, at } = owner.owner
  return endpoint.kind === 'environment' ? toRuntimeExecutionHostId(endpoint.environmentId) : at
}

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
  const sourceBranch = getUsableForkBase(sourceWorktree, sourceRepo, fork.worktreeId)
  if (!sourceBranch) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.agent.session.fork.38e41edc6e',
        'This workspace cannot be forked into a git worktree.'
      )
    )
    return false
  }
  const forkName = buildForkWorkspaceName(sourceWorktree.displayName || sourceBranch)
  const confirmedSetup = await confirmWorkspaceSetupDecision(
    useAppStore.getState,
    sourceWorktree.repoId,
    'inherit',
    creationHostId,
    () => false,
    undefined,
    setupHooksCreateSource({ baseBranch: sourceBranch })
  )
  if (confirmedSetup === 'cancelled') {
    return false
  }
  const forkNameTemplate = (name: string): string =>
    translate(
      'auto.components.terminal.pane.terminal.agent.session.fork.displayName',
      'Fork of {{name}}',
      { name }
    )
  const forkDisplayName = forkNameTemplate(
    sliceAtCodeUnitLimit(
      sourceWorktree.displayName || forkName,
      Math.max(1, 120 - forkNameTemplate('').length)
    )
  )
  let created: Awaited<ReturnType<typeof store.createWorktree>>
  try {
    created = await store.createWorktree({
      repoId: sourceWorktree.repoId,
      name: forkName,
      baseBranch: sourceBranch,
      setupDecision: confirmedSetup.setupDecision,
      telemetrySource: 'terminal_context_menu',
      displayName: forkDisplayName,
      createdWithAgent: fork.agent ?? undefined,
      // Why: a project two hosts publish refuses a host-less create; the fork belongs on its source's host.
      options: { executionHostId: creationHostId, ...pickCheckedSetupApproval(confirmedSetup) }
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
  const forkWorktreeId = created.worktree.id
  const otherOwner = resolveCreatedWorkspaceOtherOwner(created, creationHostId, {
    repoId: sourceWorktree.repoId
  })
  if (otherOwner) {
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
      target: otherOwner,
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
