import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { PREFLIGHT_PROJECT_LAUNCH_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/preflight-runtime-capabilities'
import type { ProjectLaunchContext } from '../../../../../../shared/rpc-contract/preflight/preflight-params'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AppState } from '@/store/types'
import type { DetectedAgentWake } from '@/store/slices/agent-inventory/local-detected-agent-store-state'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import {
  getContextualAgentDetectionTargetKeyForWorktree,
  parseAgentDetectionTargetKey
} from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { getRuntimeAgentInventoryKey } from '@/store/slices/agent-inventory/runtime-agent-inventory-key'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'

type DetectionReadState = Pick<
  AppState,
  | 'detectedAgentIds'
  | 'localDetectedAgentIdsByContext'
  | 'remoteDetectedAgentIds'
  | 'runtimeDetectedAgentIds'
>

type DetectionActionState = Pick<
  AppState,
  'ensureDetectedAgents' | 'ensureRemoteDetectedAgents' | 'ensureRuntimeDetectedAgents'
>

export type WorktreeAgentInventoryState = AppState

/** The agent list a detection target's host last reported; null while it has not loaded. */
export function readDetectedAgentsForTarget(
  state: DetectionReadState,
  target: AgentDetectionTarget
): TuiAgent[] | null {
  if (target.kind === 'ssh') {
    return state.remoteDetectedAgentIds[target.connectionId] ?? null
  }
  if (target.kind === 'runtime') {
    const key = getRuntimeAgentInventoryKey(target.environmentId, target.worktreeId)
    return state.runtimeDetectedAgentIds[key] ?? null
  }
  return target.contextKey
    ? (state.localDetectedAgentIdsByContext[target.contextKey] ?? null)
    : state.detectedAgentIds
}

export function ensureDetectedAgentsForTarget(
  state: DetectionActionState,
  target: AgentDetectionTarget,
  wake?: DetectedAgentWake
): Promise<TuiAgent[]> {
  if (target.kind === 'ssh') {
    return state.ensureRemoteDetectedAgents(target.connectionId)
  }
  if (target.kind === 'runtime') {
    return state.ensureRuntimeDetectedAgents(target.environmentId, target.worktreeId)
  }
  return wake
    ? state.ensureDetectedAgents(target.worktreeId, wake)
    : state.ensureDetectedAgents(target.worktreeId)
}

function detectionTargetForWorktree(
  state: AppState,
  worktreeId: string | null
): AgentDetectionTarget | undefined {
  // Why the context: a WSL-runtime workspace must not read the list a native probe wrote last.
  const target = parseAgentDetectionTargetKey(
    getContextualAgentDetectionTargetKeyForWorktree(state, worktreeId)
  )
  // Why: a local project's own runtime (native vs WSL) decides its PATH, not the focused one.
  return target?.kind === 'local' && !target.worktreeId && worktreeId
    ? { ...target, worktreeId }
    : target
}

/** The worktree host's agent list; null while unloaded or while its owner is unresolved. */
export function readDetectedAgentsForWorktree(
  state: AppState,
  worktreeId: string | null
): TuiAgent[] | null {
  const target = detectionTargetForWorktree(state, worktreeId)
  return target ? readDetectedAgentsForTarget(state, target) : null
}

/** Ask the workspace owner, including hub-owned SSH; unresolved owners list nothing rather than probing this client. */
export function ensureDetectedAgentsForWorktree(
  state: WorktreeAgentInventoryState,
  worktreeId: string | null,
  wake?: DetectedAgentWake
): Promise<TuiAgent[]> {
  const target = detectionTargetForWorktree(state, worktreeId)
  return target ? ensureDetectedAgentsForTarget(state, target, wake) : Promise.resolve([])
}

export function getDetectionTargetIdentityForWorktree(
  state: AppState,
  worktreeId: string | null
): string | null {
  const target = detectionTargetForWorktree(state, worktreeId)
  if (!target) {
    return null
  }
  // Why: a host workspace gains the host context once any WSL context appears; that is the same host.
  if (target.kind === 'local' && target.contextKey === 'host') {
    return JSON.stringify({ kind: target.kind, worktreeId: target.worktreeId })
  }
  return JSON.stringify(target)
}

export async function loadDetectedAgentsForWorktree(
  state: WorktreeAgentInventoryState,
  worktreeId: string | null,
  wake?: DetectedAgentWake
): Promise<TuiAgent[]> {
  const cached = readDetectedAgentsForWorktree(state, worktreeId)
  // Why: a shortcut pressed before the tab bar's probe lands must wait for it, not report "none".
  return cached?.length ? cached : ensureDetectedAgentsForWorktree(state, worktreeId, wake)
}

export type RepoHostFields = {
  connectionId?: string | null
  executionHostId?: string | null
  id?: string
}

/** Resolve project agents before workspace creation; paired projects return null until the new workspace identifies its server-owned SSH/WSL target. */
export function ensureDetectedAgentsForRepo(
  state: AppState,
  repo: RepoHostFields,
  wake?: DetectedAgentWake
): Promise<TuiAgent[]> | null {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  if (host?.kind === 'runtime') {
    return null
  }
  if (host?.kind === 'ssh') {
    return state.ensureRemoteDetectedAgents(host.targetId)
  }
  const focused = state.ensureDetectedAgents()
  const repoId = wake?.wakeWslDistro ? repo.id : undefined
  const runtime = getLocalRepoProjectExecutionRuntimeContext(state, repoId)
  if (!repoId || runtime?.status !== 'resolved' || runtime.runtime.kind !== 'wsl') {
    return focused
  }
  // The focused workspace may use another distro; a click may only start the project's own.
  return focused.then(async (ids) =>
    ids.length
      ? ids
      : ((await loadProjectLaunchContext({ kind: 'local' }, repoId).catch(() => null))?.agents ??
        ids)
  )
}

/** A just-created workspace's agents; names it to its project's host while the new row hydrates. */
export function ensureDetectedAgentsForNewWorktree(
  state: WorktreeAgentInventoryState,
  worktreeId: string,
  repo: RepoHostFields,
  wake?: DetectedAgentWake
): Promise<TuiAgent[]> {
  const target = detectionTargetForWorktree(state, worktreeId)
  if (target) {
    return ensureDetectedAgentsForTarget(state, target, wake)
  }
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'runtime'
    ? state.ensureRuntimeDetectedAgents(host.environmentId, worktreeId)
    : (ensureDetectedAgentsForRepo(state, repo, wake) ?? Promise.resolve([]))
}

/** Per-attempt project facts; older hosts retain their existing pre-create validation. */
export async function loadProjectLaunchContext(
  target: RuntimeClientTarget,
  repoId: string
): Promise<ProjectLaunchContext | undefined> {
  const capability = PREFLIGHT_PROJECT_LAUNCH_CONTEXT_RUNTIME_CAPABILITY
  let supported = false
  try {
    supported =
      target.kind === 'local'
        ? (await ensureLocalRuntimeCapabilities())?.includes(capability) === true
        : await runtimeEnvironmentSupportsCapability(target.environmentId, capability)
  } catch {
    // An unknown capability keeps the existing launch path.
  }
  return supported
    ? callRuntimeRpc<Extract<RpcResultByMethod['preflight.detectAgents'], { agents: unknown }>>(
        target,
        'preflight.detectAgents',
        {
          project: { repo: `id:${repoId}` }
        }
      )
    : undefined
}

/** IDs and the latest attempt outcome always describe the same target. */
export function readAgentInventoryForTarget(
  state: AppState,
  target: AgentDetectionTarget,
  includeDisabled = false
) {
  if (target.kind === 'local') {
    return state.readLocalAgentInventory(target.worktreeId, includeDisabled)
  }
  const ids = readDetectedAgentsForTarget(state, target)
  if (target.kind !== 'runtime') {
    return { ids, state: state.remoteAgentInventoryOutcome(target.connectionId) }
  }
  const key = getRuntimeAgentInventoryKey(target.environmentId, target.worktreeId)
  const unsupported = state.runtimeAgentDetectionNeedsServerUpdate[key]
  return {
    ids,
    state: unsupported ? ('unsupported' as const) : state.runtimeAgentInventoryOutcome(key)
  }
}
export function readAgentInventoryForWorktree(state: AppState, worktreeId: string) {
  const target = detectionTargetForWorktree(state, worktreeId)
  return target
    ? readAgentInventoryForTarget(state, target)
    : { ids: null, state: 'unresolved' as const }
}
