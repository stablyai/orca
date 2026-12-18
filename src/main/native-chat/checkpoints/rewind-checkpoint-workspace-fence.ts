import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  ACTIVE_RESTORE_WAIT_TIMEOUT_MS,
  canReuseCachedScope,
  createRestoreFenceDeadline,
  isWorkspaceRestoreWaitTimeoutError,
  normalizeWorkspaceWslDistro,
  resolveWorkspaceScope,
  WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE,
  workspaceScopesOverlap,
  WorkspaceRestoreWaitTimeoutError,
  type WorkspaceScope
} from './rewind-checkpoint-workspace-scope'

export {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  ACTIVE_RESTORE_WAIT_TIMEOUT_MS,
  isWorkspaceRestoreWaitTimeoutError,
  normalizeWorkspaceWslDistro,
  resolveWorkspaceScope,
  WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE,
  workspaceScopesOverlap,
  WorkspaceRestoreWaitTimeoutError,
  type WorkspaceScope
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

export type WorkspaceRestoreFenceOptions = {
  scope?: WorkspaceScope | null
  scopeHasWslRealPath?: boolean
  timeoutMs?: number
  onScope?: (scope: WorkspaceScope) => void
}

export type WorkspaceOverlapCheckOptions = WorkspaceRestoreFenceOptions & {
  signal?: AbortSignal
  workspaceId?: string
}

export class WorkspaceLockMap {
  private readonly activeTasks = new Set<ActiveWorkspaceTask>()
  private readonly activeRestores = new Set<ActiveWorkspaceRestore>()

  hasActiveRestore(excludingSessionId?: string): boolean {
    return this.hasOtherActiveRestore(excludingSessionId)
  }

  private hasOtherActiveRestore(excludingSessionId?: string): boolean {
    if (this.activeRestores.size === 0) {
      return false
    }
    if (excludingSessionId === undefined) {
      return true
    }
    for (const entry of this.activeRestores) {
      if (entry.sessionId !== excludingSessionId) {
        return true
      }
    }
    return false
  }

  private collectBlockingRestores(
    scope: WorkspaceScope | null | 'id-only',
    excludingSessionId?: string,
    workspaceId?: string
  ): Promise<void>[] {
    const blocking: Promise<void>[] = []
    for (const entry of this.activeRestores) {
      if (excludingSessionId !== undefined && entry.sessionId === excludingSessionId) {
        continue
      }
      const sameWorkspace =
        workspaceId !== undefined &&
        entry.workspaceId !== undefined &&
        entry.workspaceId === workspaceId
      // A send without a resolved folder cannot rule out overlap across workspace IDs.
      if (
        sameWorkspace ||
        scope === null ||
        (scope !== 'id-only' && workspaceScopesOverlap(scope, entry.scope))
      ) {
        blocking.push(entry.done)
      }
    }
    return blocking
  }

  private resolveScopeBounded(
    cwd: string,
    wslDistro: string | null,
    signal: AbortSignal,
    options?: WorkspaceRestoreFenceOptions
  ): Promise<WorkspaceScope> {
    if (canReuseCachedScope(options?.scope, true, options?.scopeHasWslRealPath)) {
      return Promise.resolve(options.scope)
    }
    return waitForPromiseWithSignal(
      resolveWorkspaceScope(cwd, wslDistro, { resolveWslRealPath: true, signal }),
      signal
    )
  }

  async hasOverlappingActiveRestore(
    cwd: string | null,
    wslDistro: string | null,
    excludingSessionId?: string,
    options?: WorkspaceOverlapCheckOptions
  ): Promise<boolean> {
    if (options?.signal?.aborted || !this.hasOtherActiveRestore(excludingSessionId)) {
      return false
    }
    if (cwd === null) {
      return true
    }
    if (
      options?.workspaceId !== undefined &&
      this.collectBlockingRestores('id-only', excludingSessionId, options.workspaceId).length > 0
    ) {
      return true
    }
    const budget = createRestoreFenceDeadline(
      options?.signal,
      options?.timeoutMs ?? ACTIVE_RESTORE_SCOPE_TIMEOUT_MS
    )
    let scope: WorkspaceScope
    try {
      scope = await this.resolveScopeBounded(cwd, wslDistro, budget.signal, options)
      options?.onScope?.(scope)
    } catch (error) {
      if (options?.signal?.aborted) {
        return false
      }
      if (budget.timedOut()) {
        if (!this.hasOtherActiveRestore(excludingSessionId)) {
          return false
        }
        // Fail closed when scope cannot be resolved while another restore is active.
        throw new WorkspaceRestoreWaitTimeoutError()
      }
      throw error
    } finally {
      budget.cleanup()
    }
    return this.collectBlockingRestores(scope, excludingSessionId, options?.workspaceId).length > 0
  }

  async waitForActiveRestore(
    cwd: string | null,
    wslDistro: string | null,
    signal?: AbortSignal,
    excludingSessionId?: string,
    workspaceId?: string,
    options?: WorkspaceRestoreFenceOptions
  ): Promise<void> {
    if (signal?.aborted || !this.hasOtherActiveRestore(excludingSessionId)) {
      return
    }
    const budget = createRestoreFenceDeadline(
      signal,
      options?.timeoutMs ?? ACTIVE_RESTORE_WAIT_TIMEOUT_MS
    )
    try {
      let scope: WorkspaceScope | null = null
      if (cwd !== null) {
        try {
          scope = await this.resolveScopeBounded(cwd, wslDistro, budget.signal, options)
          options?.onScope?.(scope)
        } catch (error) {
          if (signal?.aborted) {
            return
          }
          if (budget.timedOut()) {
            if (!this.hasOtherActiveRestore(excludingSessionId)) {
              return
            }
            throw new WorkspaceRestoreWaitTimeoutError()
          }
          throw error
        }
      }
      if (signal?.aborted) {
        return
      }
      for (;;) {
        const blocking = this.collectBlockingRestores(scope, excludingSessionId, workspaceId)
        if (blocking.length === 0) {
          return
        }
        try {
          await waitForPromiseWithSignal(Promise.all(blocking), budget.signal)
        } catch (error) {
          if (signal?.aborted) {
            return
          }
          if (budget.timedOut()) {
            if (this.collectBlockingRestores(scope, excludingSessionId, workspaceId).length === 0) {
              return
            }
            // Keep the restore fence registered until runRestore settles; fail closed on timeout.
            throw new WorkspaceRestoreWaitTimeoutError()
          }
          throw error
        }
        if (signal?.aborted) {
          return
        }
      }
    } finally {
      budget.cleanup()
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
    waitSignal?: AbortSignal,
    options?: { scope?: WorkspaceScope | null; onScope?: (scope: WorkspaceScope) => void }
  ): Promise<T> {
    if (waitSignal?.aborted) {
      throw waitSignal.reason ?? new Error('aborted')
    }
    const scope =
      options?.scope ??
      (await (waitSignal
        ? waitForPromiseWithSignal(
            resolveWorkspaceScope(cwd, wslDistro, { signal: waitSignal }),
            waitSignal
          )
        : resolveWorkspaceScope(cwd, wslDistro)))
    options?.onScope?.(scope)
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
