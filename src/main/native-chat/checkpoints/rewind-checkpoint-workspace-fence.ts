import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { parseWslPath, resolveWslGuestRealDirAsync } from '../../wsl/filesystem/unc-path-access'
import { runCheckpointGit } from './git-checkpoint-env'
import { resolveLocalGitTopLevel } from './git-checkpoint-repo-probe'

const WSL_TOP_LEVEL_PROBE_TIMEOUT_MS = 5_000

export type WorkspaceScope = {
  wslDistro: string | null
  cwd: string
  root: string
}

function normalizePosixPath(target: string): string {
  const normalized = path.posix.normalize(target)
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

function posixPathContains(parent: string, child: string): boolean {
  if (parent === child) {
    return true
  }
  return parent === '/' ? child.startsWith('/') : child.startsWith(`${parent}/`)
}

function localPathContains(parent: string, child: string): boolean {
  const normalizedParent = process.platform === 'win32' ? parent.toLowerCase() : parent
  const normalizedChild = process.platform === 'win32' ? child.toLowerCase() : child
  const relative = path.relative(normalizedParent, normalizedChild)
  return (
    relative === '' ||
    (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  )
}

function pathsOverlap(a: string, b: string, isWsl: boolean): boolean {
  return isWsl
    ? posixPathContains(a, b) || posixPathContains(b, a)
    : localPathContains(a, b) || localPathContains(b, a)
}

export function normalizeWorkspaceWslDistro(cwd: string, wslDistro: string | null): string | null {
  return (parseWslPath(cwd)?.distro ?? wslDistro)?.toLowerCase() ?? null
}

/** Resolve canonical workspace path and worktree top-level for overlap checks across symlinks and subdirs. */
export async function resolveWorkspaceScope(
  cwd: string,
  wslDistro: string | null,
  options?: { resolveWslTopLevel?: boolean; resolveWslRealPath?: boolean; signal?: AbortSignal }
): Promise<WorkspaceScope> {
  const parsedWsl = parseWslPath(cwd)
  const effectiveDistro = (parsedWsl?.distro ?? wslDistro)?.toLowerCase() ?? null
  if (effectiveDistro !== null) {
    const rawDistro = parsedWsl?.distro ?? wslDistro ?? effectiveDistro
    let linuxCwd = normalizePosixPath(parsedWsl ? parsedWsl.linuxPath : cwd)
    if (options?.resolveWslRealPath && process.platform === 'win32' && !options.signal?.aborted) {
      const realGuest = await resolveWslGuestRealDirAsync(rawDistro, linuxCwd).catch(() => null)
      if (realGuest) {
        linuxCwd = normalizePosixPath(realGuest)
      }
    }
    let root = linuxCwd
    if (options?.resolveWslTopLevel && !options.signal?.aborted) {
      const result = await runCheckpointGit(
        {
          cwd,
          wslDistro: rawDistro,
          ...(options.signal ? { signal: options.signal } : {}),
          timeoutMs: WSL_TOP_LEVEL_PROBE_TIMEOUT_MS
        },
        ['rev-parse', '--show-toplevel'],
        { allowNonZeroExit: true }
      ).catch(() => null)
      const topLevel = result?.exitCode === 0 ? result.stdout.trim() : ''
      if (topLevel.startsWith('/')) {
        root = normalizePosixPath(topLevel)
      }
    }
    return { wslDistro: effectiveDistro, cwd: linuxCwd, root }
  }
  const canonicalCwd = await realpath(cwd).catch(() => path.resolve(cwd))
  const topLevel = await resolveLocalGitTopLevel(canonicalCwd)
  const canonicalRoot = topLevel ? await realpath(topLevel).catch(() => topLevel) : canonicalCwd
  return { wslDistro: null, cwd: canonicalCwd, root: canonicalRoot }
}

export function workspaceScopesOverlap(a: WorkspaceScope, b: WorkspaceScope): boolean {
  if (a.wslDistro !== b.wslDistro) {
    return false
  }
  const isWsl = a.wslDistro !== null
  return pathsOverlap(a.root, b.root, isWsl) || pathsOverlap(a.cwd, b.cwd, isWsl)
}

type ActiveWorkspaceTask = {
  scope: WorkspaceScope
  done: Promise<void>
}

type ActiveWorkspaceRestore = {
  scope: WorkspaceScope
  sessionId?: string
  workspaceId?: string
  done: Promise<void>
}

export class WorkspaceLockMap {
  private readonly activeTasks = new Set<ActiveWorkspaceTask>()
  private readonly activeRestores = new Set<ActiveWorkspaceRestore>()

  hasActiveRestore(): boolean {
    return this.activeRestores.size > 0
  }

  async hasOverlappingActiveRestore(
    cwd: string,
    wslDistro: string | null,
    excludingSessionId?: string
  ): Promise<boolean> {
    if (this.activeRestores.size === 0) {
      return false
    }
    const scope = await resolveWorkspaceScope(cwd, wslDistro, { resolveWslRealPath: true })
    for (const entry of this.activeRestores) {
      if (excludingSessionId !== undefined && entry.sessionId === excludingSessionId) {
        continue
      }
      if (workspaceScopesOverlap(scope, entry.scope)) {
        return true
      }
    }
    return false
  }

  async waitForActiveRestore(
    cwd: string | null,
    wslDistro: string | null,
    signal?: AbortSignal,
    excludingSessionId?: string,
    workspaceId?: string
  ): Promise<void> {
    if (this.activeRestores.size === 0 || signal?.aborted) {
      return
    }
    let scope: WorkspaceScope | null = null
    if (cwd !== null) {
      try {
        const resolve = resolveWorkspaceScope(cwd, wslDistro, {
          resolveWslRealPath: true,
          ...(signal ? { signal } : {})
        })
        scope = await (signal ? waitForPromiseWithSignal(resolve, signal) : resolve)
      } catch (error) {
        if (signal?.aborted) {
          return
        }
        throw error
      }
    }
    if (signal?.aborted || (scope === null && workspaceId === undefined)) {
      return
    }
    for (;;) {
      const blocking: Promise<void>[] = []
      for (const entry of this.activeRestores) {
        if (excludingSessionId !== undefined && entry.sessionId === excludingSessionId) {
          continue
        }
        const sameWorkspace =
          workspaceId !== undefined &&
          entry.workspaceId !== undefined &&
          entry.workspaceId === workspaceId
        if (sameWorkspace || (scope !== null && workspaceScopesOverlap(scope, entry.scope))) {
          blocking.push(entry.done)
        }
      }
      if (blocking.length === 0) {
        return
      }
      try {
        await (signal
          ? waitForPromiseWithSignal(Promise.all(blocking), signal)
          : Promise.all(blocking))
      } catch (error) {
        if (signal?.aborted) {
          return
        }
        throw error
      }
      if (signal?.aborted) {
        return
      }
    }
  }

  async runRestore<T>(
    cwd: string,
    wslDistro: string | null,
    task: () => Promise<T>,
    options?: { sessionId?: string; workspaceId?: string }
  ): Promise<T> {
    const scope = await resolveWorkspaceScope(cwd, wslDistro, {
      resolveWslTopLevel: true,
      resolveWslRealPath: true
    })
    const deferred = Promise.withResolvers<void>()
    const entry: ActiveWorkspaceRestore = {
      scope,
      ...(options?.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      done: deferred.promise
    }
    // Register active restore before waiting for overlapping tasks or checking sibling busy state.
    this.activeRestores.add(entry)
    try {
      return await this.runWithScope(scope, task)
    } finally {
      this.activeRestores.delete(entry)
      deferred.resolve()
    }
  }

  async run<T>(
    cwd: string,
    wslDistro: string | null,
    task: () => Promise<T>,
    waitSignal?: AbortSignal
  ): Promise<T> {
    if (waitSignal?.aborted) {
      throw waitSignal.reason ?? new Error('aborted')
    }
    const scope = await (waitSignal
      ? waitForPromiseWithSignal(resolveWorkspaceScope(cwd, wslDistro), waitSignal)
      : resolveWorkspaceScope(cwd, wslDistro))
    if (waitSignal?.aborted) {
      throw waitSignal.reason ?? new Error('aborted')
    }
    return this.runWithScope(scope, task, waitSignal)
  }

  private async runWithScope<T>(
    scope: WorkspaceScope,
    task: () => Promise<T>,
    waitSignal?: AbortSignal
  ): Promise<T> {
    const predecessors: Promise<void>[] = []
    for (const existing of this.activeTasks) {
      if (workspaceScopesOverlap(scope, existing.scope)) {
        predecessors.push(existing.done)
      }
    }
    const deferred = Promise.withResolvers<void>()
    const entry: ActiveWorkspaceTask = { scope, done: deferred.promise }
    this.activeTasks.add(entry)
    const release = () => {
      this.activeTasks.delete(entry)
      deferred.resolve()
    }
    try {
      if (predecessors.length > 0) {
        await (waitSignal
          ? waitForPromiseWithSignal(Promise.all(predecessors), waitSignal)
          : Promise.all(predecessors))
      }
      if (waitSignal?.aborted) {
        throw waitSignal.reason ?? new Error('aborted')
      }
    } catch (error) {
      release()
      throw error
    }
    let taskPromise: Promise<T>
    try {
      taskPromise = task()
    } catch (error) {
      release()
      throw error
    }
    void taskPromise.then(release, release)
    return waitSignal ? waitForPromiseWithSignal(taskPromise, waitSignal) : taskPromise
  }
}
