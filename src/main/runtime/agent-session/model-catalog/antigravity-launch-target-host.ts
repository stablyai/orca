import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import { getWorkspaceRuntimePreference } from '../../../../shared/execution-host/project-runtime-preference'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { WORKSPACE_ON_OTHER_RUNTIME } from '../../../../shared/remote-runtime/protocol/preflight-runtime-capabilities'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { projectGroupHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { PreflightRuntimeContext } from '../../../ipc/preflight/preflight-runtime-target'
import { resolveLocalProjectRuntime } from '../../../workspaces/execution-host/local-folder-runtime'
import {
  resolveLocalLaunchScopeRuntime,
  resolveLocalProjectRuntimeForWorktreeId,
  resolveLocalWorkspaceRuntime
} from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { newWorktreeLaunchScope } from '../../terminal/launch/agent-launch-scope-runtime'
import {
  runtimeRepoSelectorHostId,
  runtimeRepoSelectorText,
  type RuntimeRepoSelector
} from '../../workspaces/catalog/runtime-repo-selector'

type WorkspaceScopeBase = Pick<TerminalWorkspaceLaunchScope, 'id' | 'path' | 'connectionId'>
type AntigravityWorkspaceScope = WorkspaceScopeBase &
  Partial<Pick<TerminalWorkspaceLaunchScope, 'repo' | 'folderWorkspace'>>

export type AntigravityLaunchTarget =
  | { kind: 'workspace'; scope: AntigravityWorkspaceScope }
  | { kind: 'worktree-selector'; selector: string }
  | { kind: 'repo'; selector: RuntimeRepoSelector }
  | {
      kind: 'folder-create'
      projectGroupId: string
      folderPath?: string | null
      connectionId?: string | null
    }

export type AntigravityTargetHostRuntime = Partial<
  Pick<
    OrcaRuntimeService,
    'requireStore' | 'resolveAgentDetectionHost' | 'showRepo' | 'showTerminalWorkspaceLaunchScope'
  >
>

export type NonNativeHostReason = 'ssh' | 'wsl' | 'remote'

type RuntimeStoreShape = ReturnType<OrcaRuntimeService['requireStore']>

function classifyExecutionHost(
  connectionId: string | null | undefined,
  executionHostId: string | null | undefined
): 'ssh' | 'remote' | null {
  if (connectionId) {
    return 'ssh'
  }
  const parsed = parseExecutionHostId(executionHostId)
  if (parsed?.kind === 'ssh') {
    return 'ssh'
  }
  return parsed?.kind === 'runtime' ? 'remote' : null
}

function isWslProjectRuntime(
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): boolean {
  return (
    projectRuntime !== undefined &&
    (projectRuntime.status === 'repair-required' || projectRuntime.runtime.kind === 'wsl')
  )
}

function isWslPreflightContext(context?: PreflightRuntimeContext): boolean {
  if (!context) {
    return false
  }
  return context.projectRuntime
    ? isWslProjectRuntime(context.projectRuntime)
    : Boolean(context.wslDistro?.trim() || context.wslDefault)
}

function readRuntimeStore(runtime: AntigravityTargetHostRuntime): RuntimeStoreShape | undefined {
  try {
    return runtime.requireStore?.()
  } catch {
    return undefined
  }
}

function wslReasonForRuntime(
  store: RuntimeStoreShape | undefined,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined,
  platform: NodeJS.Platform
): 'wsl' | null {
  if (isWslProjectRuntime(projectRuntime)) {
    return 'wsl'
  }
  if (
    platform === 'win32' &&
    !(projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'windows-host') &&
    isWslShellName(store?.getSettings?.().terminalWindowsShell)
  ) {
    return 'wsl'
  }
  return null
}

function stripIdPrefix(selector: string): string {
  return selector.startsWith('id:') ? selector.slice(3) : selector
}

async function inspectDetectionHost(
  runtime: AntigravityTargetHostRuntime,
  worktreeId: string | undefined,
  repoId?: string
): Promise<{
  nonNative: NonNativeHostReason | null
  projectRuntime?: ProjectExecutionRuntimeResolution
}> {
  if (typeof runtime.resolveAgentDetectionHost !== 'function') {
    return { nonNative: null }
  }
  try {
    const host = await runtime.resolveAgentDetectionHost(worktreeId, repoId)
    if (host.kind === 'ssh') {
      return { nonNative: 'ssh' }
    }
    if (isWslPreflightContext(host.context)) {
      return { nonNative: 'wsl' }
    }
    return { nonNative: null, projectRuntime: host.context?.projectRuntime }
  } catch (error) {
    return {
      nonNative:
        error instanceof Error && error.message === WORKSPACE_ON_OTHER_RUNTIME ? 'remote' : null
    }
  }
}

async function classifyWorkspaceScope(
  runtime: AntigravityTargetHostRuntime,
  scope: AntigravityWorkspaceScope,
  platform: NodeJS.Platform
): Promise<NonNativeHostReason | null> {
  const scopeHost =
    classifyExecutionHost(scope.connectionId, undefined) ??
    (scope.repo
      ? classifyExecutionHost(
          getRepoSshConnectionId(scope.repo),
          getRepoExecutionHostId(scope.repo)
        )
      : null) ??
    (scope.folderWorkspace
      ? classifyExecutionHost(
          scope.folderWorkspace.connectionId,
          scope.folderWorkspace.executionHostId
        )
      : null)
  if (scopeHost) {
    return scopeHost
  }
  if (isWslUncPath(scope.path)) {
    return 'wsl'
  }
  const detected = await inspectDetectionHost(runtime, scope.id)
  if (detected.nonNative) {
    return detected.nonNative
  }
  const store = readRuntimeStore(runtime)
  const projectRuntime =
    detected.projectRuntime ??
    (store
      ? (resolveLocalLaunchScopeRuntime(store, {
          id: scope.id,
          path: scope.path,
          connectionId: null,
          repo: scope.repo ?? null,
          folderWorkspace: scope.folderWorkspace ?? null
        }) ?? resolveLocalProjectRuntimeForWorktreeId(store, scope.id))
      : undefined)
  return wslReasonForRuntime(store, projectRuntime, platform)
}

async function classifyRepoTarget(
  runtime: AntigravityTargetHostRuntime,
  selector: RuntimeRepoSelector,
  platform: NodeJS.Platform
): Promise<NonNativeHostReason | null> {
  const qualifiedHost = classifyExecutionHost(undefined, runtimeRepoSelectorHostId(selector))
  if (qualifiedHost) {
    return qualifiedHost
  }
  const repo = typeof runtime.showRepo === 'function' ? await runtime.showRepo(selector) : undefined
  const store = readRuntimeStore(runtime)
  if (!repo) {
    const detected = await inspectDetectionHost(
      runtime,
      undefined,
      stripIdPrefix(runtimeRepoSelectorText(selector))
    )
    return detected.nonNative ?? wslReasonForRuntime(store, detected.projectRuntime, platform)
  }
  const repoHost = classifyExecutionHost(getRepoSshConnectionId(repo), getRepoExecutionHostId(repo))
  if (repoHost) {
    return repoHost
  }
  const settings = store?.getSettings?.()
  const path = settings ? newWorktreeLaunchScope(repo, settings).path : repo.path
  if (isWslUncPath(path)) {
    return 'wsl'
  }
  const detected = await inspectDetectionHost(runtime, undefined, repo.id)
  if (detected.nonNative) {
    return detected.nonNative
  }
  const projectRuntime =
    detected.projectRuntime ?? (store ? resolveLocalWorkspaceRuntime(store, repo, path) : undefined)
  return wslReasonForRuntime(store, projectRuntime, platform)
}

function classifyFolderCreateTarget(
  runtime: AntigravityTargetHostRuntime,
  target: Extract<AntigravityLaunchTarget, { kind: 'folder-create' }>,
  platform: NodeJS.Platform
): NonNativeHostReason | null {
  if (target.connectionId) {
    return 'ssh'
  }
  if (target.folderPath && isWslUncPath(target.folderPath)) {
    return 'wsl'
  }
  const store = readRuntimeStore(runtime)
  const group = store?.getProjectGroups?.().find((entry) => entry.id === target.projectGroupId)
  if (group) {
    const owner = projectGroupHookOwner(group)
    const groupHost =
      classifyExecutionHost(group.connectionId, group.executionHostId) ??
      (owner
        ? classifyExecutionHost(getRepoSshConnectionId(owner), getRepoExecutionHostId(owner))
        : null)
    if (groupHost) {
      return groupHost
    }
  }
  const effectivePath = target.folderPath?.trim() ? target.folderPath : group?.parentPath
  if (effectivePath && isWslUncPath(effectivePath)) {
    return 'wsl'
  }
  let projectRuntime: ProjectExecutionRuntimeResolution | undefined
  if (store?.getSettings && store.getProjects) {
    const project = store.getProjects().find((entry) => entry.id === target.projectGroupId)
    const preference = getWorkspaceRuntimePreference(
      project?.localWindowsRuntimePreference,
      effectivePath
    )
    projectRuntime = resolveLocalProjectRuntime(
      store,
      { id: project?.id ?? target.projectGroupId, localWindowsRuntimePreference: preference },
      undefined,
      Boolean(project?.localWindowsRuntimePreference) || preference.kind !== 'wsl'
    )
  }
  return wslReasonForRuntime(store, projectRuntime, platform)
}

/** Identify SSH, Windows WSL, or non-local targets whose Antigravity catalog lives off-host. */
export async function classifyAntigravityNonNativeTarget(
  runtime: AntigravityTargetHostRuntime,
  target: AntigravityLaunchTarget | undefined,
  platform: NodeJS.Platform
): Promise<NonNativeHostReason | null> {
  if (!target) {
    return null
  }
  if (target.kind === 'workspace') {
    return classifyWorkspaceScope(runtime, target.scope, platform)
  }
  if (target.kind === 'worktree-selector') {
    if (typeof runtime.showTerminalWorkspaceLaunchScope === 'function') {
      const scope = await runtime.showTerminalWorkspaceLaunchScope(target.selector)
      return classifyWorkspaceScope(runtime, scope, platform)
    }
    const worktreeId = stripIdPrefix(target.selector)
    const detected = await inspectDetectionHost(runtime, worktreeId)
    if (detected.nonNative) {
      return detected.nonNative
    }
    const store = readRuntimeStore(runtime)
    const projectRuntime =
      detected.projectRuntime ?? resolveLocalProjectRuntimeForWorktreeId(store, worktreeId)
    return wslReasonForRuntime(store, projectRuntime, platform)
  }
  if (target.kind === 'repo') {
    return classifyRepoTarget(runtime, target.selector, platform)
  }
  return classifyFolderCreateTarget(runtime, target, platform)
}
