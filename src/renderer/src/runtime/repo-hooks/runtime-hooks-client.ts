import type {
  HookCheckResult,
  IssueCommandReadResult
} from '../../../../shared/rpc-contract/repo-rpc-results'
import type { GroupHookCheckResult } from '../../../../shared/project/groups/project-group-hooks'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { SetupScriptImportCandidate } from '../../../../shared/workspace-setup/setup-script-imports'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { repoHooksCheckWakeParams } from '../../../../shared/workspace-setup/hooks/repo-hooks-check-wake'
import type { RepoCommandKind } from '../../../../shared/workspace-setup/repo-command-kind'
import type { SetupHooksCreateSource } from '../../../../shared/worktree/setup-hooks-create-source'
import { toRuntimeRepoIdSelector } from '../../../../shared/repository/repo-selector'

/** The repo's own host: a server's runtime, or this app (with `hostId`) for local and SSH repos. */
function getHookInspectionTarget(hostId: ExecutionHostId): RuntimeClientTarget {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target) {
    throw new Error('The project host is unresolved.')
  }
  return target
}

/** `background`: a render-driven probe that must not boot a stopped WSL distro; launches omit it. `createSource`: read the ref a create checks out. */
export async function checkRuntimeHooks(
  hostId: ExecutionHostId,
  repoId: string,
  options: {
    background?: boolean
    createSource?: SetupHooksCreateSource
    signal?: AbortSignal
  } = {}
): Promise<HookCheckResult> {
  const target = getHookInspectionTarget(hostId)
  const createSource = options.createSource ? { createSource: options.createSource } : {}
  if (target.kind !== 'environment') {
    return window.api.hooks.check({
      repoId,
      hostId,
      ...(options.background ? { background: true } : {}),
      ...createSource
    })
  }
  return callRuntimeRpc(
    target,
    'repo.hooksCheck',
    {
      repo: toRuntimeRepoIdSelector(repoId),
      ...repoHooksCheckWakeParams(options.background),
      ...createSource
    },
    {
      timeoutMs: 15_000,
      ...(options.background ? { background: true } : {}),
      ...(options.signal ? { signal: options.signal } : {})
    }
  )
}

export async function inspectRuntimeSetupScriptImports(
  hostId: ExecutionHostId,
  repoId: string,
  options: { signal?: AbortSignal } = {}
): Promise<SetupScriptImportCandidate[]> {
  const target = getHookInspectionTarget(hostId)
  if (target.kind !== 'environment') {
    return window.api.hooks.inspectSetupScriptImports({ repoId, hostId })
  }
  return callRuntimeRpc(
    target,
    'repo.setupScriptImports',
    { repo: toRuntimeRepoIdSelector(repoId) },
    { timeoutMs: 15_000, ...(options.signal ? { signal: options.signal } : {}) }
  )
}

/** `wakeWslDistro`: a launch, a user act that may start the repo's stopped WSL distro. */
export async function readRuntimeIssueCommand(
  hostId: ExecutionHostId,
  repoId: string,
  options: { wakeWslDistro?: boolean; kind?: RepoCommandKind } = {}
): Promise<IssueCommandReadResult> {
  const { kind = 'issue' } = options
  const wake = options.wakeWslDistro ? { wakeWslDistro: true } : {}
  const target = getHookInspectionTarget(hostId)
  if (target.kind !== 'environment') {
    return window.api.hooks.readIssueCommand({ repoId, hostId, ...wake, kind })
  }
  return callRuntimeRpc(
    target,
    kind === 'review' ? 'repo.reviewCommandRead' : 'repo.issueCommandRead',
    { repo: toRuntimeRepoIdSelector(repoId), ...wake },
    { timeoutMs: 15_000 }
  )
}

/** `wakeWslDistro`: the user saving their own edit, which may start the repo's stopped WSL distro. */
export async function writeRuntimeIssueCommand(
  hostId: ExecutionHostId,
  repoId: string,
  content: string,
  options: { wakeWslDistro?: boolean; kind?: RepoCommandKind } = {}
): Promise<void> {
  const { kind = 'issue' } = options
  const wake = options.wakeWslDistro ? { wakeWslDistro: true } : {}
  const target = getHookInspectionTarget(hostId)
  if (target.kind !== 'environment') {
    await window.api.hooks.writeIssueCommand({ repoId, content, hostId, ...wake, kind })
    return
  }
  await callRuntimeRpc(
    target,
    kind === 'review' ? 'repo.reviewCommandWrite' : 'repo.issueCommandWrite',
    { repo: toRuntimeRepoIdSelector(repoId), content, ...wake },
    { timeoutMs: 15_000 }
  )
}

export async function checkRuntimeGroupHooks(
  hostId: ExecutionHostId,
  groupId: string,
  options: { background?: boolean } = {}
): Promise<GroupHookCheckResult> {
  const target = getHookInspectionTarget(hostId)
  return target.kind === 'environment'
    ? callRuntimeRpc(
        target,
        'projectGroup.checkHooks',
        { groupId, ...options },
        { timeoutMs: 15_000 }
      )
    : window.api.projectGroups.checkHooks({ groupId, ...options })
}
