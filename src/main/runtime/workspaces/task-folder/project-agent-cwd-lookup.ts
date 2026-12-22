import {
  getConnectionExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { resolveTaskFolderAgentLaunchCwd } from '../../../../shared/project/task-folder/project-agent-cwd'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  readWorktreeMetaForHost,
  type HostQualifiedWorktreeMetaStore
} from '../../../persistence/host-qualified-worktree-meta'
import type { Store } from '../../../persistence/loading-store/store'

export type ProjectAgentCwdLookupStore = Partial<
  Pick<Store, 'getProjects' | 'getProjectHostSetups'> &
    Pick<HostQualifiedWorktreeMetaStore, 'getWorktreeMetaForHost'>
>

export function readConfiguredProjectAgentCwd(
  store: ProjectAgentCwdLookupStore | null | undefined,
  target: {
    projectId?: string
    repoId?: string
    hostId?: ExecutionHostId
  }
): string | undefined {
  if (!store) {
    return undefined
  }
  const projects = store.getProjects?.() ?? []
  if (target.projectId) {
    const project = projects.find((entry) => entry.id === target.projectId)
    if (project?.config && project.config.agentCwd !== undefined) {
      return project.config.agentCwd || undefined
    }
  }
  if (!target.repoId) {
    return undefined
  }
  const setup = store
    .getProjectHostSetups?.()
    .find(
      (entry) =>
        entry.repoId === target.repoId &&
        (!target.hostId || !entry.hostId || entry.hostId === target.hostId)
    )
  if (!setup) {
    return undefined
  }
  return projects.find((entry) => entry.id === setup.projectId)?.config?.agentCwd
}

export function resolveAgentLaunchCwdForWorktree(
  store: ProjectAgentCwdLookupStore | null | undefined,
  args: {
    worktreeId?: string
    repoId?: string | null
    projectId?: string | null
    worktreePath?: string | null
    taskFolderRoot?: string | null
    connectionId?: string | null
    requestedCwd?: string | null
  }
): string | undefined {
  const hostId = getConnectionExecutionHostId(args.connectionId)
  const meta =
    store && args.worktreeId ? readWorktreeMetaForHost(store, args.worktreeId, hostId) : undefined
  const taskFolderRoot = args.taskFolderRoot ?? meta?.taskFolderRoot
  if (!taskFolderRoot) {
    return args.requestedCwd?.trim() || undefined
  }
  const parsedWorktree = args.worktreeId ? splitWorktreeIdForFilesystem(args.worktreeId) : null
  const repoId = args.repoId ?? parsedWorktree?.repoId
  const configuredAgentCwd = readConfiguredProjectAgentCwd(store, {
    projectId: args.projectId ?? meta?.projectId,
    repoId,
    hostId
  })
  return resolveTaskFolderAgentLaunchCwd({
    taskFolderRoot,
    worktreePath: args.worktreePath ?? parsedWorktree?.worktreePath,
    requestedCwd: args.requestedCwd,
    configuredAgentCwd
  })
}

export function withConfiguredAgentLaunchCwd<TOpts extends { cwd?: string }>(
  store: ProjectAgentCwdLookupStore | null | undefined,
  workspace: { id: string; connectionId?: string | null; repo?: { id: string } | null },
  opts: TOpts,
  createdWorktree?: { repoId?: string; projectId?: string; path?: string; taskFolderRoot?: string }
): TOpts {
  const nextCwd = resolveAgentLaunchCwdForWorktree(store, {
    worktreeId: workspace.id,
    repoId: workspace.repo?.id ?? createdWorktree?.repoId,
    projectId: createdWorktree?.projectId,
    worktreePath: createdWorktree?.path,
    taskFolderRoot: createdWorktree?.taskFolderRoot,
    connectionId: workspace.connectionId,
    requestedCwd: opts.cwd
  })
  return nextCwd && nextCwd !== opts.cwd ? { ...opts, cwd: nextCwd } : opts
}

export async function resolveTerminalCreateOptionsWithAgentCwd<
  TOpts extends { cwd?: string; startupAgent?: unknown; launchAgent?: unknown }
>(
  store: ProjectAgentCwdLookupStore | null | undefined,
  workspace: { id: string; connectionId?: string | null; repo?: { id: string } | null },
  opts: TOpts,
  createdWorktree:
    | { repoId?: string; projectId?: string; path?: string; taskFolderRoot?: string }
    | undefined,
  resolveOptions: (nextOpts: TOpts) => Promise<TOpts>
): Promise<TOpts> {
  const requestedOpts =
    opts.startupAgent || opts.launchAgent
      ? withConfiguredAgentLaunchCwd(store, workspace, opts, createdWorktree)
      : opts
  const plannedOpts = await resolveOptions(requestedOpts)
  return plannedOpts.launchAgent && plannedOpts.cwd === opts.cwd
    ? withConfiguredAgentLaunchCwd(store, workspace, plannedOpts, createdWorktree)
    : plannedOpts
}

/** Return a multi-repo chat's initial pinned launch directory only when distinct from taskFolderRoot and present on disk. */
export async function resolveExistingProjectAgentLaunchDirectory(
  store: ProjectAgentCwdLookupStore | null | undefined,
  args: {
    worktreeId?: string
    repoId?: string | null
    projectId?: string | null
    worktreePath?: string | null
    taskFolderRoot?: string | null
    connectionId?: string | null
  },
  directoryExists: (targetPath: string) => Promise<boolean>
): Promise<string | undefined> {
  if (!args.taskFolderRoot) {
    return undefined
  }
  const candidate = resolveAgentLaunchCwdForWorktree(store, args)
  if (
    !candidate ||
    normalizeRuntimePathForComparison(candidate) ===
      normalizeRuntimePathForComparison(args.taskFolderRoot)
  ) {
    return undefined
  }
  return (await directoryExists(candidate)) ? candidate : undefined
}
