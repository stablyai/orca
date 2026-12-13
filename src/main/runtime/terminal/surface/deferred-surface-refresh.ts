/** Merge a suppressed refresh request into pending quit-deferred row refresh state. */
export function mergeDeferredSurfaceRefresh(
  current: 'all' | 'changed' | null,
  also: Set<string>,
  only: Iterable<string> | undefined,
  changedOnly: boolean
): 'all' | 'changed' | null {
  if (only === undefined) {
    return current === 'all' || !changedOnly ? 'all' : 'changed'
  }
  if (current !== 'all') {
    for (const worktreeId of only) {
      also.add(worktreeId)
    }
  }
  return current
}

/** Macrotask slice driver for bulk background `changedOnly` row refreshes. */
export type RowRefreshSliceMeta = {
  refresh: 'all' | 'changed' | null
  alsoCount: number
  force: boolean
}

export function createScheduledSurfaceRefreshDriver(deps: {
  isSuppressed: () => boolean
  refreshRows: (changedOnly: boolean, budgetMs?: number) => boolean
  refreshSubset: (also: Iterable<string>) => boolean
  hasDeferredRows: () => boolean
  republish: (force: boolean) => void
  verifyScheduled: (meta: RowRefreshSliceMeta, force: boolean) => void
  sliceBudgetMs?: number
}) {
  const budgetMs = deps.sliceBudgetMs ?? 8
  let scheduled = false
  let forceNext = false
  let refreshNext: 'all' | 'changed' | null = null
  let refreshAlso = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let sliceMeta: RowRefreshSliceMeta | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const drain = (sliceBudget?: number) => {
    if (sliceBudget === undefined) {
      clearTimer()
    }
    const refresh = refreshNext
    const also = refreshAlso
    refreshNext = null
    refreshAlso = new Set()
    const changed = refresh === 'changed'
    let rowsChanged = refresh
      ? deps.refreshRows(changed, changed ? sliceBudget : undefined)
      : deps.hasDeferredRows() && deps.refreshRows(true, sliceBudget)
    if (also.size > 0 && refresh !== 'all') {
      rowsChanged = deps.refreshSubset(also) || rowsChanged
    }
    return { refresh, alsoCount: also.size, rowsChanged }
  }

  const armSlice = (): void => {
    if (timer !== null || deps.isSuppressed()) {
      return
    }
    const handle = setTimeout(() => {
      timer = null
      if (deps.isSuppressed()) {
        return
      }
      const { rowsChanged } = drain(budgetMs)
      if (deps.hasDeferredRows()) {
        if (rowsChanged) {
          deps.republish(true)
        }
        armSlice()
        return
      }
      const completed = sliceMeta
      sliceMeta = null
      const force = Boolean(completed?.force || rowsChanged)
      deps.republish(force)
      if (completed) {
        deps.verifyScheduled(completed, force)
      }
    }, 0)
    if (typeof handle.unref === 'function') {
      handle.unref()
    }
    timer = handle
  }

  const schedule = (opts: { force?: boolean; refresh?: 'all' | 'changed' } = {}): void => {
    forceNext ||= opts.force === true
    refreshNext = refreshNext === 'all' ? 'all' : (opts.refresh ?? refreshNext)
    if (scheduled || deps.isSuppressed()) {
      return
    }
    scheduled = true
    queueMicrotask(() => {
      if (deps.isSuppressed()) {
        scheduled = false
        clearTimer()
        return
      }
      const force = forceNext
      scheduled = false
      forceNext = false
      const { refresh, alsoCount, rowsChanged } = drain(budgetMs)
      const effectiveForce = force || rowsChanged
      deps.republish(effectiveForce)
      if (deps.hasDeferredRows()) {
        sliceMeta = { refresh, alsoCount, force: effectiveForce }
        armSlice()
        return
      }
      sliceMeta = null
      deps.verifyScheduled({ refresh, alsoCount, force: effectiveForce }, effectiveForce)
    })
  }

  return {
    schedule,
    drainNow: () => drain(undefined),
    markForce: () => {
      forceNext = true
    },
    clearForce: () => {
      forceNext = false
    },
    hasForce: () => forceNext,
    addAlso: (worktreeId: string) => {
      refreshAlso.add(worktreeId)
    },
    mergeSuppressed: (only: Iterable<string> | undefined, changedOnly: boolean) => {
      refreshNext = mergeDeferredSurfaceRefresh(refreshNext, refreshAlso, only, changedOnly)
    },
    clearQueuedFullRefresh: () => {
      refreshNext = null
      refreshAlso.clear()
      clearTimer()
      sliceMeta = null
    },
    resumeIfPending: () => {
      if (
        !deps.isSuppressed() &&
        (forceNext || refreshNext !== null || refreshAlso.size > 0 || deps.hasDeferredRows())
      ) {
        schedule()
      }
    }
  }
}
