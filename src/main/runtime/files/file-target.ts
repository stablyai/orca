import {
  joinWorktreeRelativePath,
  normalizeRuntimeRelativePath
} from '../../filesystem/runtime-relative-paths'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitWorktreeInfo, Worktree } from '#shared/worktree/types'
import {
  ExecutionHostNotDispatchableError,
  resolveFilesystemRouteForHost
} from '../../providers/execution-host-provider-dispatch'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'
import {
  resolveRuntimeReadAuthorizedPath,
  type ProjectAncestorAuthCache
} from './runtime-read-authorized-path'
import type {
  createLocalFilesystemProvider,
  LocalFilesystemProvider,
  LocalFilesystemProviderOptions
} from '../../providers/filesystem/local-provider'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import { assertPassiveReadEntersNoStoppedDistro } from '../../wsl/filesystem/wsl-passive-link-read'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'

export type ResolvedRuntimeFileWorktree = Worktree & { git: GitWorktreeInfo }

export type ResolvedRuntimeFileTarget = {
  checkoutPath?: string
  worktree: ResolvedRuntimeFileWorktree
  /** Required resolved host: optional connectionId once collapsed runtime/unresolved into local (#11163). */
  executionHostId: ExecutionHostId
}

export type RuntimeFileExplorerPath = {
  worktree: ResolvedRuntimeFileWorktree
  path: string
  executionHostId: ExecutionHostId
}

/** This process serves local/SSH routes only. runtime:<env> belongs to that environment's server;
 * its nested SSH id is scoped by environment and must never enter this client's SSH namespace. */
type RuntimeFileRoute =
  | { kind: 'local'; createProvider: typeof createLocalFilesystemProvider }
  /** Unsupported SSH routes must fail/degrade to empty, never read locally. */
  | { kind: 'ssh'; connectionId: string }

export function runtimeFileRouteForTarget(target: {
  executionHostId: ExecutionHostId
}): RuntimeFileRoute {
  const route = resolveFilesystemRouteForHost(target.executionHostId)
  switch (route.kind) {
    case 'local':
      return { kind: 'local', createProvider: route.createProvider }
    case 'ssh':
      return { kind: 'ssh', connectionId: route.connectionId }
    case 'runtime':
      throw new ExecutionHostNotDispatchableError(route.hostId)
  }
}

export type RuntimeLocalFileHost = Omit<LocalFilesystemProviderOptions, 'resolveAuthorizedPath'>

export function requireLocalRuntimeFileRoute(target: {
  executionHostId: ExecutionHostId
}): Extract<RuntimeFileRoute, { kind: 'local' }> {
  const route = runtimeFileRouteForTarget(target)
  if (route.kind === 'ssh') {
    throw new SshHostNotServedError(route.connectionId)
  }
  return route
}

/** Its writes can start a stopped WSL distro; `stat` and `readDir` go through `requireRuntimeReadFileProvider`, which never does. */
export function requireRuntimeFileProvider(
  target: { executionHostId: ExecutionHostId },
  host: RuntimeLocalFileHost
): LocalFilesystemProvider {
  return requireLocalRuntimeFileRoute(target).createProvider({
    requireStore: () => host.requireStore(),
    resolveAuthorizedPath: resolveRuntimeAuthorizedPath
  })
}

type RuntimeReadFileProvider = Pick<LocalFilesystemProvider, 'readDir' | 'stat' | 'pathsExist'>

/** Clients also read on reconnects and restores, and can't say which was a click: none starts a distro. */
export function guardRuntimeRead<T>(path: string, read: () => Promise<T>): Promise<T> {
  return guardWslUncPathAccess(path, read, { retryStartsIt: false })
}

/** The read a save does first: a save is a user act, so it may start the distro like its write. */
export function guardRuntimeSaveRead<T>(path: string, read: () => Promise<T>): Promise<T> {
  return guardWslUncPathAccess(path, read, { wake: true })
}

/** guardRuntimeRead for a read without path authorization, which would check the path's links. */
export function guardRuntimeLinkedRead<T>(
  path: string,
  read: () => Promise<T>,
  alsoReads: readonly string[] = []
): Promise<T> {
  return guardRuntimeRead(path, async () => {
    for (const each of new Set([path, ...alsoReads])) {
      await assertPassiveReadEntersNoStoppedDistro(each)
    }
    return read()
  })
}

/** `forSave` is missing from older clients: their view and a save's read look alike, so neither is held back. */
export function guardRuntimeGrantRead<T>(
  path: string,
  forSave: boolean | undefined,
  read: () => Promise<T>
): Promise<T> {
  if (forSave === undefined) {
    return read()
  }
  return forSave ? guardRuntimeSaveRead(path, read) : guardRuntimeLinkedRead(path, read)
}

export function requireRuntimeReadFileProvider(
  target: { executionHostId: ExecutionHostId },
  host: RuntimeLocalFileHost,
  options: {
    allowProjectFolderLinks?: boolean
    ancestorAuthCache?: ProjectAncestorAuthCache
  } = {}
): RuntimeReadFileProvider {
  const { allowProjectFolderLinks, ancestorAuthCache } = options
  const provider = requireLocalRuntimeFileRoute(target).createProvider({
    requireStore: () => host.requireStore(),
    resolveAuthorizedPath:
      allowProjectFolderLinks === true
        ? (targetPath, store) =>
            resolveRuntimeReadAuthorizedPath(targetPath, store, ancestorAuthCache)
        : resolveRuntimeAuthorizedPath
  })
  return {
    readDir: (path, readOptions) =>
      guardRuntimeRead(path, () => provider.readDir(path, readOptions)),
    stat: (path) => guardRuntimeRead(path, () => provider.stat(path)),
    ...(provider.pathsExist ? { pathsExist: provider.pathsExist } : {})
  }
}

/** Local yields undefined; runtime hosts throw rather than expose nested SSH ids in this client's namespace. */
export function runtimeFileSshTargetId(target: {
  executionHostId: ExecutionHostId
}): string | undefined {
  const route = runtimeFileRouteForTarget(target)
  return route.kind === 'ssh' ? route.connectionId : undefined
}

export async function resolveFileExplorerPath(
  host: { resolveRuntimeFileTarget(selector: string): Promise<ResolvedRuntimeFileTarget> },
  worktreeSelector: string,
  relativePath: string
): Promise<RuntimeFileExplorerPath> {
  const [target] = await resolveFileExplorerPaths(host, worktreeSelector, [relativePath])
  return target
}

export async function resolveFileExplorerPaths(
  host: { resolveRuntimeFileTarget(selector: string): Promise<ResolvedRuntimeFileTarget> },
  worktreeSelector: string,
  relativePaths: readonly string[]
): Promise<RuntimeFileExplorerPath[]> {
  const target = await host.resolveRuntimeFileTarget(worktreeSelector)
  return relativePaths.map((relativePath) => ({
    worktree: target.worktree,
    path: joinWorktreeRelativePath(
      target.worktree.path,
      normalizeRuntimeRelativePath(relativePath, target.worktree.path)
    ),
    executionHostId: target.executionHostId
  }))
}
