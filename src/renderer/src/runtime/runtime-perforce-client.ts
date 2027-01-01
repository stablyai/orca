import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type {
  PerforceOperationName,
  PerforceOperationParams,
  PerforceOperationResult
} from '../../../shared/perforce/perforce-operations'
import {
  normalizePerforceSettings,
  perforceRequestTimeoutMs,
  perforceSettingsForRemoteHost,
  type PerforceSettings
} from '../../../shared/perforce/perforce-settings'
import {
  PERFORCE_COPY_REQUEST_TIMEOUT_MS,
  type PerforceCopyOperationName,
  type PerforceCopyOperationParams,
  type PerforceCopyOperationResult
} from '../../../shared/perforce/workspace-copy/workspace-copy-operations'
import type { WorkspaceCopyIpcResult } from '../../../shared/perforce/workspace-copy/workspace-copy-types'
import {
  PERFORCE_RUNTIME_CAPABILITY,
  PERFORCE_UPDATE_REQUIRED_MESSAGE
} from '../../../shared/perforce/perforce-runtime-capability'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getRuntimeGitScope,
  resolveLocalWorktreePath,
  type RuntimeGitContext
} from './source-control/git/runtime-git-client-context'
import { callRuntimeRpc } from './rpc/calls/runtime-rpc-call'
import { assertRuntimeEnvironmentCapability } from './rpc/compatibility/runtime-capability-proof'
import { ensureRuntimeEnvironmentCompatible } from './rpc/compatibility/runtime-compatibility-probe'
import { toRuntimeWorktreeSelector } from './rpc/targets/runtime-worktree-selector'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

export type PerforceClientSettings = Partial<
  Pick<GlobalSettings, 'perforce' | 'agentCmdOverrides' | 'defaultTuiAgent'>
>

/**
 * The workspace a Perforce request runs in, routed like Git: through this desktop (a local folder
 * or an SSH host's) or to the Orca server that owns it. `settings` are the owner-routed settings.
 */
export type PerforceWorkspaceTarget = RuntimeGitContext & {
  settings: PerforceClientSettings | null | undefined
}

/** Identifies a workspace across hosts, for caches keyed by workspace. */
export function perforceWorkspaceKey(target: PerforceWorkspaceTarget): string {
  return `${getRuntimeGitScope(target.target, target.connectionId) ?? ''}|${target.worktreePath}`
}

/** What a remote host receives: this user's Settings > Perforce minus the machine-specific ones. */
export function remotePerforceSettings(
  settings: Pick<PerforceClientSettings, 'perforce'> | null | undefined
): PerforceSettings {
  return perforceSettingsForRemoteHost(normalizePerforceSettings(settings?.perforce))
}

/**
 * Refuses before calling a host whose Orca build has no perforce.* methods. `wake` is for the user's
 * own act, which may wake an idle-stopped WSL host before its capabilities are read.
 */
export async function assertPerforceRuntime(
  target: RuntimeClientTarget,
  options: { wake?: boolean } = {}
): Promise<void> {
  if (target.kind === 'environment') {
    if (options.wake) {
      await ensureRuntimeEnvironmentCompatible(target.environmentId, { wake: true })
    }
    const assertCapability = (): Promise<void> =>
      assertRuntimeEnvironmentCapability(
        target.environmentId,
        PERFORCE_RUNTIME_CAPABILITY,
        PERFORCE_UPDATE_REQUIRED_MESSAGE
      )
    try {
      await assertCapability()
    } catch (error) {
      // Why: a cached compatibility answer skips the wake, and an expired capability read never wakes.
      if (!options.wake || !isIdleStopRefusal(error)) {
        throw error
      }
      await callRuntimeRpc(target, 'status.get', undefined, { wake: true })
      await assertCapability()
    }
  }
}

function isIdleStopRefusal(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === RUNTIME_IDLE_STOPPED_ERROR_CODE
  )
}

/** This desktop's Perforce IPC; a paired browser has none, so a workspace it cannot route fails here. */
function desktopPerforceApi(): Window['api']['perforce'] {
  if (isPairedWebClientWindow()) {
    throw new Error(
      'Orca could not tell which server owns this workspace. Reconnect and try again.'
    )
  }
  return window.api.perforce
}

/**
 * One p4 operation where the workspace lives. `wake` is for the user's own act, which may wake an
 * idle-stopped host; background polls leave it off.
 */
export async function runPerforceOperation<K extends PerforceOperationName>(
  target: PerforceWorkspaceTarget,
  operation: K,
  params: PerforceOperationParams[K],
  options: { wake?: boolean } = {}
): Promise<PerforceOperationResult<K>> {
  const runtimeTarget = target.target
  if (runtimeTarget.kind === 'local' || !target.worktreeId) {
    return desktopPerforceApi().run(operation, {
      ...params,
      worktreePath: resolveLocalWorktreePath(target),
      ...(target.connectionId ? { connectionId: target.connectionId } : {})
    })
  }
  await assertPerforceRuntime(runtimeTarget, options)
  const settings = remotePerforceSettings(target.settings)
  return callRuntimeRpc<PerforceOperationResult<K>>(
    runtimeTarget,
    `perforce.${operation}`,
    { ...params, worktree: toRuntimeWorktreeSelector(target.worktreeId), settings },
    {
      timeoutMs: perforceRequestTimeoutMs(settings, operation),
      ...(options.wake ? { wake: true } : {})
    }
  )
}

/** `runPerforceOperation` bound to one workspace. */
export function perforceOperationsFor(
  target: PerforceWorkspaceTarget,
  options: { wake?: boolean } = {}
) {
  return <K extends PerforceOperationName>(
    operation: K,
    params: PerforceOperationParams[K]
  ): Promise<PerforceOperationResult<K>> => runPerforceOperation(target, operation, params, options)
}

/** A Perforce folder project, routed to the host that owns it; `settings` are its owner-routed settings. */
export type PerforceProjectTarget = {
  /** Transport to the project's owner. */
  target: RuntimeClientTarget
  settings: PerforceClientSettings | null | undefined
  repoId: string
  /** The project's execution host, for a desktop that has the same project id on several hosts. */
  hostId?: ExecutionHostId
}

/**
 * One copy operation of a Perforce folder project; failures come back as `{ ok: false }` on every
 * route. `wake` is for the user's own act, which may wake an idle-stopped host.
 */
export async function runPerforceCopyOperation<K extends PerforceCopyOperationName>(
  target: PerforceProjectTarget,
  operation: K,
  params: PerforceCopyOperationParams<K>,
  options: { wake?: boolean } = {}
): Promise<WorkspaceCopyIpcResult<PerforceCopyOperationResult<K>>> {
  const runtimeTarget = target.target
  try {
    if (runtimeTarget.kind === 'local') {
      return await desktopPerforceApi().runCopy(operation, {
        ...params,
        repoId: target.repoId,
        ...(target.hostId ? { hostId: target.hostId } : {})
      })
    }
    await assertPerforceRuntime(runtimeTarget, options)
    const value = await callRuntimeRpc<PerforceCopyOperationResult<K>>(
      runtimeTarget,
      `perforce.${operation}`,
      { ...params, repo: `id:${target.repoId}`, settings: remotePerforceSettings(target.settings) },
      { timeoutMs: PERFORCE_COPY_REQUEST_TIMEOUT_MS, ...(options.wake ? { wake: true } : {}) }
    )
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export type PerforceDescriptionResult =
  | { success: true; message: string }
  | { success: false; error: string }

/** Drafts a changelist description where the workspace lives, with this user's agent choices. */
export async function generatePerforceDescription(
  target: PerforceWorkspaceTarget,
  request: { changelist: 'default' | 'new' | number; filePaths: string[] },
  options: { wake?: boolean } = {}
): Promise<PerforceDescriptionResult> {
  const runtimeTarget = target.target
  if (runtimeTarget.kind === 'local' || !target.worktreeId) {
    return desktopPerforceApi().generateDescription({
      ...request,
      worktreePath: resolveLocalWorktreePath(target),
      ...(target.connectionId ? { connectionId: target.connectionId } : {})
    })
  }
  await assertPerforceRuntime(runtimeTarget, options)
  const { agentCmdOverrides, defaultTuiAgent } = target.settings ?? {}
  return callRuntimeRpc<PerforceDescriptionResult>(
    runtimeTarget,
    'perforce.generateDescription',
    {
      ...request,
      worktree: toRuntimeWorktreeSelector(target.worktreeId),
      settings: remotePerforceSettings(target.settings),
      ...(agentCmdOverrides ? { agentCmdOverrides } : {}),
      // Why: 'blank' (no default agent) is not an agent; leaving it out lets the host choose.
      ...(defaultTuiAgent === null || isTuiAgent(defaultTuiAgent) ? { defaultTuiAgent } : {})
    },
    { timeoutMs: 75_000, ...(options.wake ? { wake: true } : {}) }
  )
}
