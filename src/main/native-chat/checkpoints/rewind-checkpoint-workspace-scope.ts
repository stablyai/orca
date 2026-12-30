import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { parseWslPath, resolveWslGuestRealDirAsync } from '../../wsl/filesystem/unc-path-access'
import { runCheckpointGit } from './git/git-checkpoint-env'
import { resolveLocalGitTopLevel } from './git/git-checkpoint-repo-probe'

const WSL_TOP_LEVEL_PROBE_TIMEOUT_MS = 5_000
export const ACTIVE_RESTORE_WAIT_TIMEOUT_MS = 30_000
export const ACTIVE_RESTORE_SCOPE_TIMEOUT_MS = 5_000
export const WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE =
  'Cannot send while a file rewind is still updating this workspace. Wait for the rewind to finish and try again.'

export class WorkspaceRestoreWaitTimeoutError extends Error {
  constructor(message = WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE) {
    super(message)
    this.name = 'WorkspaceRestoreWaitTimeoutError'
  }
}

export function isWorkspaceRestoreWaitTimeoutError(
  error: unknown
): error is WorkspaceRestoreWaitTimeoutError {
  return error instanceof WorkspaceRestoreWaitTimeoutError
}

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
  const fallbackCwd = path.resolve(cwd)
  if (options?.signal?.aborted) {
    return { wslDistro: null, cwd: fallbackCwd, root: fallbackCwd }
  }
  const canonicalCwd = await realpath(cwd).catch(() => fallbackCwd)
  if (options?.signal?.aborted) {
    return { wslDistro: null, cwd: canonicalCwd, root: canonicalCwd }
  }
  const topLevel = await resolveLocalGitTopLevel(canonicalCwd, options?.signal)
  if (options?.signal?.aborted) {
    return { wslDistro: null, cwd: canonicalCwd, root: topLevel ?? canonicalCwd }
  }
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

export function createRestoreFenceDeadline(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController()
  let expired = false
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason)
    return { signal: controller.signal, timedOut: () => false, cleanup: () => {} }
  }
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      expired = true
      controller.abort(new WorkspaceRestoreWaitTimeoutError())
    }
  }, timeoutMs)
  const onCallerAbort = () => {
    clearTimeout(timer)
    controller.abort(callerSignal?.reason)
  }
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  return {
    signal: controller.signal,
    timedOut: () => expired,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    }
  }
}

export function canReuseCachedScope(
  cachedScope: WorkspaceScope | null | undefined,
  resolveWslRealPath: boolean,
  cachedScopeHasWslRealPath?: boolean
): cachedScope is WorkspaceScope {
  return Boolean(
    cachedScope &&
    (!resolveWslRealPath ||
      cachedScope.wslDistro === null ||
      process.platform !== 'win32' ||
      cachedScopeHasWslRealPath)
  )
}
