import type { PRCheckContext, PRCheckSuite } from './pr-check-rollup'

type ActionsCheckRun = { key: string; checkRunId: number; workflowRunId: number; suiteId: number }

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
