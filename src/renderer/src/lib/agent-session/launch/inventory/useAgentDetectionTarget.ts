import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useMemo } from 'react'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { AgentDetectionTarget } from './useDetectedAgents'
import type { AppState } from '@/store/types'
import { getLocalDetectionContextKey } from './local-detection-context-key'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'

export const AGENT_DETECTION_LOCAL_TARGET_KEY = 'local'

// Why the workspace rides along: the paired host resolves that workspace's runtime (e.g. WSL).
function getRuntimeAgentDetectionTargetKey(environmentId: string, worktreeId: string): string {
  return `runtime:${encodeURIComponent(environmentId)}:${encodeURIComponent(worktreeId)}`
}

function getLocalAgentDetectionTargetKey(worktreeId: string): string {
  return worktreeId === FLOATING_TERMINAL_WORKTREE_ID
    ? `${AGENT_DETECTION_LOCAL_TARGET_KEY}:${encodeURIComponent(worktreeId)}:host`
    : AGENT_DETECTION_LOCAL_TARGET_KEY
}

export type AgentDetectionOwnerState = Parameters<typeof getConnectionIdFromState>[0] &
  WorktreeRuntimeOwnerState

/** Resolve the workspace’s proven local/SSH/runtime owner, remaining undefined through hydration. Return a primitive selector key to avoid allocating targets on every store write. */
export function getAgentDetectionTargetKeyForWorktree(
  state: AgentDetectionOwnerState,
  worktreeId: string | null,
  executionHostId?: ExecutionHostId
): string | undefined {
  if (executionHostId && worktreeId) {
    if (
      getResolvedExecutionHostIdForWorktree(state, worktreeId, executionHostId) !== executionHostId
    ) {
      return undefined
    }
    const host = parseExecutionHostId(executionHostId)
    if (host?.kind === 'runtime') {
      return getRuntimeAgentDetectionTargetKey(host.environmentId, worktreeId)
    }
    if (host?.kind === 'ssh') {
      return `ssh:${host.targetId}`
    }
    return getLocalAgentDetectionTargetKey(worktreeId)
  }
  if (worktreeId === null) {
    return AGENT_DETECTION_LOCAL_TARGET_KEY
  }
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
    // Why: probing one twin's agents would show the other host's install state.
    if (owner.kind === 'ambiguous') {
      return undefined
    }
    if (owner.environmentId) {
      return getRuntimeAgentDetectionTargetKey(owner.environmentId, worktreeId)
    }
    // Hostless folders can span hosts; reject ambiguity before focused-runtime fallback.
    if (getConnectionIdFromState(state, worktreeId) === undefined) {
      return undefined
    }
  } else if (getResolvedExecutionHostIdForWorktree(state, worktreeId) === null) {
    // Repo hydration can precede remote workspace ownership; stay unresolved instead of probing a misleading local repo row.
    return undefined
  }
  const executionHost = parseExecutionHostId(getExecutionHostIdForWorktree(state, worktreeId))
  if (executionHost?.kind === 'ssh') {
    return `ssh:${executionHost.targetId}`
  }
  if (executionHost?.kind === 'runtime') {
    return getRuntimeAgentDetectionTargetKey(executionHost.environmentId, worktreeId)
  }
  return getLocalAgentDetectionTargetKey(worktreeId)
}

export function parseAgentDetectionTargetKey(
  key: string | undefined
): AgentDetectionTarget | undefined {
  if (key === undefined) {
    return undefined
  }
  if (key === AGENT_DETECTION_LOCAL_TARGET_KEY) {
    return { kind: 'local' }
  }
  if (key.startsWith(`${AGENT_DETECTION_LOCAL_TARGET_KEY}:`)) {
    const [encodedWorktreeId, encodedContextKey] = key
      .slice(`${AGENT_DETECTION_LOCAL_TARGET_KEY}:`.length)
      .split(':')
    if (!encodedWorktreeId || !encodedContextKey) {
      return { kind: 'local' }
    }
    try {
      return {
        kind: 'local',
        worktreeId: decodeURIComponent(encodedWorktreeId),
        contextKey: decodeURIComponent(encodedContextKey)
      }
    } catch {
      return { kind: 'local' }
    }
  }
  if (key.startsWith('ssh:')) {
    return { kind: 'ssh', connectionId: key.slice('ssh:'.length) }
  }
  if (key.startsWith('runtime:')) {
    const [encodedEnvironmentId = '', encodedWorktreeId] = key.slice('runtime:'.length).split(':')
    try {
      const environmentId = decodeURIComponent(encodedEnvironmentId)
      return encodedWorktreeId
        ? { kind: 'runtime', environmentId, worktreeId: decodeURIComponent(encodedWorktreeId) }
        : { kind: 'runtime', environmentId }
    } catch {
      return { kind: 'runtime', environmentId: encodedEnvironmentId }
    }
  }
  return { kind: 'local' }
}

/**
 * The target key with a local workspace's own runtime context: a WSL-runtime and a native
 * workspace both resolve to `local`, and the shared list holds whichever context detected last.
 */
export function getContextualAgentDetectionTargetKeyForWorktree(
  state: AppState,
  worktreeId: string | null,
  executionHostId?: ExecutionHostId
): string | undefined {
  return withLocalDetectionContext(
    getAgentDetectionTargetKeyForWorktree(state, worktreeId, executionHostId),
    state,
    worktreeId
  )
}

/** Qualify a bare local key with the workspace's runtime context; other keys pass through. */
export function withLocalDetectionContext(
  key: string | undefined,
  state: AppState,
  worktreeId: string | null
): string | undefined {
  if (key !== AGENT_DETECTION_LOCAL_TARGET_KEY || worktreeId === null) {
    return key
  }
  const contextKey = getLocalDetectionContextKey(state, worktreeId)
  return contextKey === null
    ? key
    : `${AGENT_DETECTION_LOCAL_TARGET_KEY}:${encodeURIComponent(worktreeId)}:${encodeURIComponent(contextKey)}`
}

export function agentDetectionTargetForHost(
  executionHostId: string | undefined,
  worktreeId?: string | null
): AgentDetectionTarget | undefined {
  const host = executionHostId ? parseExecutionHostId(executionHostId) : null
  if (!host) {
    return undefined
  }
  if (host.kind === 'runtime') {
    return { kind: 'runtime', environmentId: host.environmentId, worktreeId }
  }
  if (host.kind === 'ssh') {
    return { kind: 'ssh', connectionId: host.targetId }
  }
  return { kind: 'local', worktreeId }
}

export function useAgentDetectionTargetForWorktree(
  worktreeId: string | null,
  executionHostId?: ExecutionHostId
): AgentDetectionTarget | undefined {
  // A primitive key: the menu re-renders only when the workspace's target or context changes.
  const key = useAppStateValue((s) =>
    getContextualAgentDetectionTargetKeyForWorktree(s, worktreeId, executionHostId)
  )
  return useMemo(() => parseAgentDetectionTargetKey(key), [key])
}
