import type { PRCheckContext, PRCheckSuite } from './pr-check-rollup'

export type ActionsCheckRun = { key: string; checkRunId: number; workflowRunId: number }

// Like `gh pr checks` (workflow, event, check name), but by workflow id, not name.
export function actionsCheckKey(
  workflowId: number,
  event: string | null | undefined,
  name: string | null | undefined
): string {
  return JSON.stringify([workflowId, event ?? '', name ?? ''])
}

/** Marks the runs whose check has a newer check run in another workflow run. */
export function supersededActionsRuns(runs: readonly (ActionsCheckRun | null)[]): boolean[] {
  const newest = new Map<string, ActionsCheckRun>()
  for (const run of runs) {
    if (run && run.checkRunId > (newest.get(run.key)?.checkRunId ?? -1)) {
      newest.set(run.key, run)
    }
  }
  return runs.map((run) => run !== null && newest.get(run.key)?.workflowRunId !== run.workflowRunId)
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
    key: actionsCheckKey(workflowId, run.event, context.name),
    checkRunId: context.databaseId,
    workflowRunId: run.databaseId
  }
}

/** Drops Actions check runs whose workflow run was superseded by a newer run of the same check,
 *  e.g. by cancel-in-progress, along with their suites. Same-named jobs inside the newest
 *  workflow run all stay. */
export function withoutSupersededCheckRuns(
  contexts: PRCheckContext[],
  suites: PRCheckSuite[]
): { contexts: PRCheckContext[]; suites: PRCheckSuite[] } {
  const superseded = supersededActionsRuns(contexts.map(actionsCheckRun))
  const supersededSuites = new Set<number>()
  const kept = contexts.filter((context, index) => {
    if (!superseded[index]) {
      return true
    }
    // Why: a dropped suite would otherwise look run-less and could read as pending approval.
    if (context.__typename === 'CheckRun') {
      supersededSuites.add(context.checkSuite.databaseId)
    }
    return false
  })
  return {
    contexts: kept,
    suites: suites.filter((suite) => !supersededSuites.has(suite.databaseId))
  }
}
