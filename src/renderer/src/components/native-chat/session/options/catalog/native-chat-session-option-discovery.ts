import { createClaudeCatalogOptions } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import { catalogModelsFromModelDiscovery } from '../../../../../../../shared/native-chat/input/session-options/native-chat-discovered-catalog-models'
import {
  getCommitMessageModelDiscoveryHostKeyForLocalRuntime,
  getCommitMessageModelDiscoveryHostKeyForScope,
  LOCAL_COMMIT_MESSAGE_HOST_KEY
} from '../../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { hasExplicitTuiLaunchCommand } from '../../../../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import {
  getConnectionIdForWorktreeCopy,
  getConnectionIdFromState
} from '@/lib/workspace/ownership/connection-owner-resolution'
import type { ExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import {
  getLocalProjectExecutionRuntimeContext,
  getWslDistroFromPath
} from '@/runtime/hosts/preflight/local-preflight-context'
import { discoverRuntimeCommitMessageModels } from '@/runtime/source-control/git/runtime-git-model-discovery'
import { getRuntimeGitScope } from '@/runtime/source-control/git/runtime-git-client-context'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { WorkspaceOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { selectFileListWorktree } from '@/store/workspaces/selection/known-worktree-selection'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import type { CatalogModel } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { AgentSessionModelCatalogResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { joinHostModelListingWait } from '../../../../../../../shared/agent-session/options/model-catalog/host-model-listing-waits'

export type NativeChatModelDiscoveryContext = {
  hostKey: string
  runtime: RuntimeGitContext
}

export function resolveNativeChatModelDiscoveryHostKey(
  state: Parameters<typeof getLocalProjectExecutionRuntimeContext>[0],
  worktreeId: string | null,
  worktreePath: string,
  scope: string | null | undefined
): string {
  if (scope !== null) {
    return getCommitMessageModelDiscoveryHostKeyForScope(scope)
  }
  const localProjectRuntime = getLocalProjectExecutionRuntimeContext(state, worktreeId)
  const wslDistro =
    localProjectRuntime?.status === 'resolved' && localProjectRuntime.runtime.kind === 'wsl'
      ? localProjectRuntime.runtime.distro
      : getWslDistroFromPath(worktreePath)
  return getCommitMessageModelDiscoveryHostKeyForLocalRuntime(wslDistro)
}

export function resolveNativeChatModelDiscoveryContext(
  terminalTabId: string
): NativeChatModelDiscoveryContext | null {
  const state = useAppStore.getState()
  const worktreeId =
    Object.entries(state.tabsByWorktree ?? {}).find(([, tabs]) =>
      tabs.some((tab) => tab.id === terminalTabId)
    )?.[0] ?? null
  const runtime = resolveWorktreeModelDiscoveryRuntime(state, worktreeId)
  if (!runtime) {
    return null
  }
  // The context omits a null connection id; the host key still needs it to mean "this machine".
  const scope = getRuntimeGitScope(runtime.target, getConnectionIdFromState(state, worktreeId))
  return {
    hostKey: resolveNativeChatModelDiscoveryHostKey(state, worktreeId, runtime.worktreePath, scope),
    runtime
  }
}

/** How to ask a worktree's owner for models; null when the owner cannot be named. */
export type WorktreeModelDiscoveryState = WorkspaceOwnerState &
  Pick<AppState, 'floatingWorkspacePath'>

export function resolveWorktreeModelDiscoveryRuntime(
  state: WorktreeModelDiscoveryState,
  worktreeId: string | null,
  copy?: { hostId: ExecutionHostId; path: string }
): RuntimeGitContext | null {
  const connectionId =
    worktreeId && copy
      ? getConnectionIdForWorktreeCopy(state, worktreeId, copy.hostId)
      : getConnectionIdFromState(state, worktreeId)
  if (worktreeId && connectionId === undefined) {
    return null
  }
  // Why: discovery asks the worktree's owner; an owner the rows can't name gets no models.
  const target = worktreeId
    ? runtimeTargetForWorkspaceOwner(state, { workspaceId: worktreeId, hostId: copy?.hostId })
    : ({ kind: 'local' } as const)
  if (!target) {
    return null
  }
  return {
    target,
    prefs: state.settings,
    worktreeId,
    worktreePath: copy?.path ?? selectFileListWorktree(state, worktreeId)?.path ?? '',
    ...(connectionId ? { connectionId } : {})
  }
}

/** Agent-picker CLI discovery: the selected workspace's owner, else this machine for a repo draft. */
export function resolveAgentPickerCliDiscovery(
  state: ReturnType<typeof useAppStore.getState>,
  draft: {
    workspaceId?: string
    hostId?: ExecutionHostId
    path?: string
    localRepoPath: string | null
  }
): { runtime: RuntimeGitContext | null; connectionId?: string; environmentId: string | null } {
  const { workspaceId, hostId, path, localRepoPath } = draft
  const runtime: RuntimeGitContext | null =
    workspaceId && hostId && path !== undefined
      ? resolveWorktreeModelDiscoveryRuntime(state, workspaceId, { hostId, path })
      : localRepoPath === null
        ? null
        : {
            target: { kind: 'local' },
            prefs: state.settings,
            worktreeId: null,
            worktreePath: localRepoPath
          }
  return {
    runtime,
    connectionId: runtime?.connectionId,
    environmentId: runtime?.target.kind === 'environment' ? runtime.target.environmentId : null
  }
}

function catalogModelsFromHostCatalog(
  agent: 'claude' | 'codex',
  models: AgentSessionModelOption[]
): CatalogModel[] {
  return models.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.description ? { description: model.description } : {}),
    ...(model.resolvedModel ? { resolvedModel: model.resolvedModel } : {}),
    ...(model.isDefault ? { isDefault: true as const } : {}),
    options:
      agent === 'claude'
        ? createClaudeCatalogOptions({
            effortLevelIds: model.efforts.map((effort) => effort.value),
            ...(model.supportsFastMode !== undefined
              ? { supportsFastMode: model.supportsFastMode }
              : {})
          })
        : []
  }))
}

type LocalHostCatalogAgent = 'claude' | 'codex'

const TUI_MODEL_CATALOG_WAIT_PREFIX = 'tui-model-catalog'

export type NativeChatModelDiscoveryCallbacks = {
  onModels: (models: readonly CatalogModel[]) => void
  onSettled: () => void
}

/** Returns true when a host-catalog read/wait was cancelled; false when a one-shot CLI probe must finish. */
export type CancelNativeChatModelDiscovery = () => boolean

function localHostCatalogAgent(agent: AgentType): LocalHostCatalogAgent | null {
  return agent === 'claude' ? 'claude' : agent === 'codex' ? 'codex' : null
}

// Only local proves native ownership; paired keys may cover SSH/WSL, and custom commands need CLI discovery.
export function usesLocalHostModelCatalog(
  agent: AgentType,
  context: Pick<RuntimeGitContext, 'prefs'>,
  hostKey?: string
): boolean {
  const hostCatalogAgent = localHostCatalogAgent(agent)
  return (
    hostCatalogAgent !== null &&
    hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY &&
    !hasExplicitTuiLaunchCommand(context.prefs, hostCatalogAgent)
  )
}

function readLocalHostModelCatalog(
  agent: LocalHostCatalogAgent,
  waitForListing: boolean
): Promise<AgentSessionModelCatalogResult> {
  return callStructuredAgentSession<AgentSessionModelCatalogResult>(
    { kind: 'local' },
    'agentSession.modelCatalog',
    waitForListing ? { agent, waitForListing: true } : { agent }
  )
}

/** Reads this machine's host catalog (waiting on in-flight listings), falling back to CLI discovery for older/remote hosts. */
export function startNativeChatCatalogModelDiscovery(
  agent: AgentType,
  context: RuntimeGitContext,
  hostKey: string | undefined,
  callbacks: NativeChatModelDiscoveryCallbacks
): CancelNativeChatModelDiscovery {
  let cancelled = false
  let cliFallbackRunning = false
  let leaveWait: (() => void) | null = null

  const publish = (models: readonly CatalogModel[] | null): void => {
    if (!cancelled && models && models.length > 0) {
      callbacks.onModels(models)
    }
  }
  const settle = (): void => {
    if (!cancelled) {
      callbacks.onSettled()
    }
  }
  const runCliFallback = (): void => {
    cliFallbackRunning = true
    void discoverRuntimeCommitMessageModels(context, agent)
      .then((result) => {
        publish(catalogModelsFromModelDiscovery(agent, result))
        settle()
      })
      .catch(() => {
        settle()
      })
  }
  const finalizeHostResult = (
    hostAgent: LocalHostCatalogAgent,
    result: AgentSessionModelCatalogResult | null,
    publishedModels: boolean
  ): void => {
    const hasModels = result !== null && result.origin !== 'unknown' && result.models.length > 0
    if (hasModels) {
      publish(catalogModelsFromHostCatalog(hostAgent, result.models))
    }
    if (hasModels || publishedModels || result?.unavailable !== undefined) {
      settle()
      return
    }
    runCliFallback()
  }

  const hostCatalogAgent = usesLocalHostModelCatalog(agent, context, hostKey)
    ? localHostCatalogAgent(agent)
    : null
  if (hostCatalogAgent) {
    void readLocalHostModelCatalog(hostCatalogAgent, false)
      .then((result) => {
        if (cancelled) {
          return
        }
        if (result.listingInProgress === true) {
          let publishedModels = false
          if (result.origin !== 'unknown' && result.models.length > 0) {
            publishedModels = true
            publish(catalogModelsFromHostCatalog(hostCatalogAgent, result.models))
          }
          const waitKey = `${TUI_MODEL_CATALOG_WAIT_PREFIX}\u0000${LOCAL_COMMIT_MESSAGE_HOST_KEY}\u0000${hostCatalogAgent}`
          leaveWait = joinHostModelListingWait(
            waitKey,
            () => readLocalHostModelCatalog(hostCatalogAgent, true),
            (waited) => {
              if (cancelled) {
                return
              }
              if (waited?.listingInProgress) {
                if (waited.origin !== 'unknown' && waited.models.length > 0) {
                  publishedModels = true
                  publish(catalogModelsFromHostCatalog(hostCatalogAgent, waited.models))
                }
                return
              }
              leaveWait = null
              finalizeHostResult(hostCatalogAgent, waited, publishedModels)
            }
          )
          return
        }
        finalizeHostResult(hostCatalogAgent, result, false)
      })
      .catch(() => {
        if (!cancelled) {
          runCliFallback()
        }
      })
  } else {
    runCliFallback()
  }

  return () => {
    // Once a one-shot CLI probe is running, keep the enrichment entry pending so remounts coalesce onto it.
    if (cliFallbackRunning) {
      return false
    }
    cancelled = true
    leaveWait?.()
    leaveWait = null
    return true
  }
}
