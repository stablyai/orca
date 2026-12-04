import type { GroupHookCheckResult } from '../../../../shared/project/groups/project-group-hooks'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { SetupScriptImportCandidate } from '../../../../shared/workspace-setup/setup-script-imports'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { repoHooksCheckWakeParams } from '../../../../shared/workspace-setup/hooks/repo-hooks-check-wake'
import type { SetupHooksCreateSource } from '../../../../shared/worktree/setup-hooks-create-source'

/** The repo's own host: a server's runtime, or this app (with `hostId`) for local and SSH repos. */
function getHookInspectionTarget(hostId: ExecutionHostId): RuntimeClientTarget {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target) {
    throw new Error('The project host is unresolved.')
  }
  return target
}

export type HookCheckResult = {
  status?: 'ok' | 'error'
  hasHooks: boolean
  hooks: OrcaHooks | null
  mayNeedUpdate: boolean
  /** A background check refused because the repo's WSL distro is stopped or didn't answer. */
  unavailable?: 'wsl-distro-stopped' | 'wsl-distro-unverifiable'
}

export type IssueCommandReadResult = {
  status?: 'ok' | 'error'
  localContent: string | null
  sharedContent: string | null
  effectiveContent: string | null
  localFilePath: string
  source: 'local' | 'shared' | 'none'
  localUntracked?: true
  /** A stopped WSL distro refused the read (E9); the content is unknown, not empty. */
  refusedWslDistro?: string
}

/** `background`: a render-driven probe that must not boot a stopped WSL distro (E9); launches omit it. `createSource`: read the ref a create checks out. */
export async function checkRuntimeHooks(
  hostId: ExecutionHostId,
  repoId: string,
  options: {
    background?: boolean
    createSource?: SetupHooksCreateSource
    signal?: AbortSignal
    inspectionToken?: string
  } = {}
): Promise<HookCheckResult> {
  const target = getHookInspectionTarget(hostId)
  const createSource = options.createSource ? { createSource: options.createSource } : {}
  if (target.kind !== 'environment') {
    return window.api.hooks.check({
      repoId,
      hostId,
      ...(options.background ? { background: true } : {}),
      ...(options.inspectionToken ? { inspectionToken: options.inspectionToken } : {}),
      ...createSource
    })
  }
  return callRuntimeRpc<HookCheckResult>(
    target,
    'repo.hooksCheck',
    { repo: repoId, ...repoHooksCheckWakeParams(options.background), ...createSource },
    { timeoutMs: 15_000, ...(options.signal ? { signal: options.signal } : {}) }
  )
}

export async function inspectRuntimeSetupScriptImports(
  hostId: ExecutionHostId,
  repoId: string
): Promise<SetupScriptImportCandidate[]> {
  const target = getHookInspectionTarget(hostId)
  if (target.kind !== 'environment') {
    return window.api.hooks.inspectSetupScriptImports({ repoId, hostId })
  }
  return callRuntimeRpc<SetupScriptImportCandidate[]>(
    target,
    'repo.setupScriptImports',
    { repo: repoId },
    { timeoutMs: 15_000 }
  )
}

/** `wakeWslDistro`: a launch, a user act that may start the repo's stopped WSL distro (E9). */
export async function readRuntimeIssueCommand(
  hostId: ExecutionHostId,
  repoId: string,
  options: { wakeWslDistro?: boolean } = {}
): Promise<IssueCommandReadResult> {
  const wake = options.wakeWslDistro ? { wakeWslDistro: true } : {}
  const target = getHookInspectionTarget(hostId)
  if (target.kind !== 'environment') {
    return window.api.hooks.readIssueCommand({ repoId, hostId, ...wake })
  }
  return callRuntimeRpc<IssueCommandReadResult>(
    target,
    'repo.issueCommandRead',
    { repo: repoId, ...wake },
    { timeoutMs: 15_000 }
  )
}

/** `wakeWslDistro`: the user saving their own edit, which may start the repo's stopped WSL distro. */
export async function writeRuntimeIssueCommand(
  hostId: ExecutionHostId,
  repoId: string,
  content: string,
  options: { wakeWslDistro?: boolean } = {}
): Promise<void> {
  const wake = options.wakeWslDistro ? { wakeWslDistro: true } : {}
  const target = getHookInspectionTarget(hostId)
  if (target.kind !== 'environment') {
    await window.api.hooks.writeIssueCommand({ repoId, content, hostId, ...wake })
    return
  }
  await callRuntimeRpc(
    target,
    'repo.issueCommandWrite',
    { repo: repoId, content, ...wake },
    { timeoutMs: 15_000 }
  )
}

export type { GroupHookCheckResult } from '../../../../shared/project/groups/project-group-hooks'

export async function checkRuntimeGroupHooks(
  hostId: ExecutionHostId,
  groupId: string,
  options: { background?: boolean; signal?: AbortSignal; inspectionToken?: string } = {}
): Promise<GroupHookCheckResult> {
  const target = getHookInspectionTarget(hostId)
  return target.kind === 'environment'
    ? callRuntimeRpc<GroupHookCheckResult>(
        target,
        'projectGroup.checkHooks',
        {
          groupId,
          ...(options.background !== undefined ? { background: options.background } : {})
        },
        { timeoutMs: 15_000, ...(options.signal ? { signal: options.signal } : {}) }
      )
    : window.api.projectGroups.checkHooks({
        groupId,
        ...(options.background !== undefined ? { background: options.background } : {}),
        ...(options.inspectionToken ? { inspectionToken: options.inspectionToken } : {})
      })
}
