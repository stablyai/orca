import type {
  CoordinatorJoinEndpoint,
  JoinablePool,
  WorkerChart
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { poolChartSettings } from './pool-chart-values'
import {
  helmLeaves,
  helmValue,
  renderHelmSets,
  shellWord
} from '../../../../shared/orchestration/helm/helm-command-words'
import { pinnedChartRef } from '../../../../shared/orchestration/worker-join/worker-chart-pin'

/** Stands in for a pool link in a command that is shown but not run. */
export const MASKED_POOL_LINK = '•••'

/**
 * The one command that installs (or upgrades) the pool from the published chart: its namespace,
 * the join Secret (made by the chart from join.link) and the pods, which join by themselves. The
 * link is a secret: shown only as MASKED_POOL_LINK, or once on the owner's explicit reveal.
 */
export function renderPoolInstallCommand(
  pool: JoinablePool,
  coordinator: CoordinatorJoinEndpoint,
  chart: WorkerChart,
  link: string,
  managerLink: string | null = null
): string {
  const sets = renderHelmSets(
    poolChartSettings(pool, coordinator).flatMap(([path, value]) => helmLeaves(path, value))
  )
  return [
    `helm upgrade --install ${shellWord(pool.name)} ${shellWord(pinnedChartRef(chart))}`,
    `--namespace ${shellWord(pool.namespace)} --create-namespace`,
    ...sets,
    `--set-string ${shellWord(`join.link=${helmValue(link)}`)}`,
    ...(managerLink
      ? [`--set-string ${shellWord(`join.managerLink=${helmValue(managerLink)}`)}`]
      : [])
  ].join(' \\\n  ')
}
