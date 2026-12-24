import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import '../../../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { PREFLIGHT_PROJECT_LAUNCH_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/preflight-runtime-capabilities'
import type { ProjectLaunchContext } from '../../../../../../shared/rpc-contract/preflight/preflight-params'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AppState } from '@/store/types'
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
import {
  agentListForLaunch,
  isIncompleteAgentList
} from '@/store/slices/agent-inventory/incomplete-agent-lists'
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
  | 'ensureDetectedAgents'
  | 'scanAllLocalAgentFolders'
  | 'ensureRemoteDetectedAgents'
  | 'ensureRuntimeDetectedAgents'
  | 'scanAllRuntimeAgentFolders'
>

/** The agent a launch wants, when it names one; read after detection, beside which it may load. */
export type WantedAgent = () =>
  | TuiAgent
  | 'blank'
  | null
  | undefined
  | Promise<TuiAgent | 'blank' | null | undefined>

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

function ensureListedAgents(
  state: DetectionActionState,
  target: AgentDetectionTarget
): Promise<TuiAgent[]> {
  if (target.kind === 'ssh') {
    return state.ensureRemoteDetectedAgents(target.connectionId)
  }
  if (target.kind === 'runtime') {
    return state.ensureRuntimeDetectedAgents(target.environmentId, target.worktreeId)
  }
  return state.ensureDetectedAgents(target.worktreeId)
}

/** A launch's list. When an incomplete one lacks the wanted agent, this waits for every folder, so
 *  no other agent stands in for it; null when that scan fails too. */
export async function ensureDetectedAgentsForTarget(
  state: DetectionActionState,
  target: AgentDetectionTarget,
  wanted: WantedAgent,
  listed: TuiAgent[] | null = null
): Promise<TuiAgent[] | null> {
  const list = listed?.length ? listed : await ensureListedAgents(state, target)
  if (target.kind === 'ssh' || !isIncompleteAgentList(list)) {
    return list
  }
  return (
    agentListForLaunch(list, await wanted()) ??
    (target.kind === 'runtime'
      ? state.scanAllRuntimeAgentFolders(target.environmentId, target.worktreeId)
      : state.scanAllLocalAgentFolders(target.worktreeId))
  )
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
  wanted: WantedAgent
): Promise<TuiAgent[] | null> {
  const target = detectionTargetForWorktree(state, worktreeId)
  return target ? ensureDetectedAgentsForTarget(state, target, wanted) : Promise.resolve([])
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
  wanted: WantedAgent
): Promise<TuiAgent[] | null> {
  const target = detectionTargetForWorktree(state, worktreeId)
  // Why: a shortcut pressed before the tab bar's probe lands must wait for it, not report "none".
  return target
    ? ensureDetectedAgentsForTarget(
        state,
        target,
        wanted,
        readDetectedAgentsForTarget(state, target)
      )
    : []
}

export type RepoHostFields = { connectionId?: string | null; executionHostId?: string | null }

/** Resolve project agents before workspace creation; paired projects return null until the new workspace identifies its server-owned SSH/WSL target. */
export function ensureDetectedAgentsForRepo(
  state: DetectionActionState,
  repo: RepoHostFields,
  wanted: WantedAgent
): Promise<TuiAgent[] | null> | null {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  if (host?.kind === 'runtime') {
    return null
  }
  return ensureDetectedAgentsForTarget(
    state,
    host?.kind === 'ssh' ? { kind: 'ssh', connectionId: host.targetId } : { kind: 'local' },
    wanted
  )
}

/** A just-created workspace's agents; names it to its project's host while the new row hydrates. */
export function ensureDetectedAgentsForNewWorktree(
  state: WorktreeAgentInventoryState,
  worktreeId: string,
  repo: RepoHostFields,
  wanted: WantedAgent
): Promise<TuiAgent[] | null> {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  const target =
    detectionTargetForWorktree(state, worktreeId) ??
    (host?.kind === 'runtime'
      ? { kind: 'runtime' as const, environmentId: host.environmentId, worktreeId }
      : null)
  return target
    ? ensureDetectedAgentsForTarget(state, target, wanted)
    : (ensureDetectedAgentsForRepo(state, repo, wanted) ?? Promise.resolve([]))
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
    ? callRuntimeRpc<ProjectLaunchContext>(target, 'preflight.detectAgents', {
        project: { repo: `id:${repoId}` }
      })
    : undefined
}

/** IDs and the latest attempt outcome always describe the same target. */
export function readAgentInventoryForTarget(state: AppState, target: AgentDetectionTarget) {
  const inventory = readListedInventory(state, target)
  return inventory.state === 'successful' && isIncompleteAgentList(inventory.ids)
    ? { ids: inventory.ids, state: 'incomplete' as const }
    : inventory
}

function readListedInventory(state: AppState, target: AgentDetectionTarget) {
  if (target.kind === 'local') {
    return state.readLocalAgentInventory(target.worktreeId)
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
