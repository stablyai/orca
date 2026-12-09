import type { PRCheckContext, PRCheckPages, PRCheckSuite } from './pr-check-rollup'

type ActionsCheckRun = { key: string; checkRunId: number; workflowRunId: number; suiteId: number }

export function latestActionsRuns<
  T extends {
    id: number
    workflow_id?: number
    event?: string
    check_suite_id?: number | null
  }
>(runs: readonly T[]): { runs: T[]; supersededSuites: Set<number> } {
  const key = (run: T) => JSON.stringify([run.workflow_id, run.event])
  const latest = new Map<string, number>()
  for (const run of runs) {
    if (run.workflow_id !== undefined) {
      const identity = key(run)
      latest.set(identity, Math.max(latest.get(identity) ?? 0, run.id))
    }
  }
  const supersededSuites = new Set<number>()
  const kept = runs.filter((run) => {
    if (run.workflow_id === undefined || latest.get(key(run)) === run.id) {
      return true
    }
    if (run.check_suite_id != null) {
      supersededSuites.add(run.check_suite_id)
    }
    return false
  })
  return { runs: kept, supersededSuites }
}

export function withoutActionSuites(
  pages: PRCheckPages,
  supersededSuites: ReadonlySet<number>
): PRCheckPages {
  return {
    ...pages,
    contexts: pages.contexts.filter(
      (row) => row.__typename !== 'CheckRun' || !supersededSuites.has(row.checkSuite.databaseId)
    ),
    suites: pages.suites.filter((suite) => !supersededSuites.has(suite.databaseId))
  }
}

function actionsCheckRun(context: PRCheckContext): ActionsCheckRun | null {
  if (context.__typename !== 'CheckRun' || typeof context.databaseId !== 'number') {
    return null
  }
  const run = context.checkSuite.workflowRun
  const workflowId = run?.workflow?.databaseId
  if (typeof run?.databaseId !== 'number' || typeof workflowId !== 'number') {
    return null
  }
  return {
    // Like `gh pr checks` (workflow, event, check name), but by workflow id, not name.
    key: JSON.stringify([workflowId, run.event ?? '', context.name ?? '']),
    checkRunId: context.databaseId,
    workflowRunId: run.databaseId,
    suiteId: context.checkSuite.databaseId
  }
}

/** Drops Actions check runs whose workflow run was superseded by a newer run of the same check,
 *  e.g. by cancel-in-progress, along with their suites. Same-named jobs inside the newest
 *  workflow run all stay. */
export function withoutSupersededCheckRuns(
  contexts: PRCheckContext[],
  suites: PRCheckSuite[]
): { contexts: PRCheckContext[]; suites: PRCheckSuite[] } {
  const runs = contexts.map(actionsCheckRun)
  const newest = new Map<string, ActionsCheckRun>()
  for (const run of runs) {
    if (run && run.checkRunId > (newest.get(run.key)?.checkRunId ?? -1)) {
      newest.set(run.key, run)
    }
  }
  const supersededSuites = new Set<number>()
  const kept = contexts.filter((_, index) => {
    const run = runs[index]
    if (!run || newest.get(run.key)?.workflowRunId === run.workflowRunId) {
      return true
    }
    // Why: a dropped suite would otherwise look run-less and could read as pending approval.
    supersededSuites.add(run.suiteId)
    return false
  })
  return {
    contexts: kept,
    suites: suites.filter((suite) => !supersededSuites.has(suite.databaseId))
  }
}
