import { useMemo } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useWindowHostChoice } from '../../host-picker/use-window-host-choice'
import type { UnifiedProjectGroup } from '../workspace-attribution/resource-usage-merge-types'
import {
  fleetCoordinatorHostId,
  resourceFleetPicks,
  type ResourceFleetPick
} from './resource-fleet-picks'
import { useResourceFleets, type ResourceFleet } from './use-resource-fleets'
import { useFleetWorkerMemory, type FleetWorkerMemoryState } from './use-fleet-worker-memory'
import { fleetWorkerProjectGroups } from './resource-fleet-worker-rows'

export type ResourceFleetPickView = {
  /** The fleet the shown machine coordinates, if any. */
  fleet: ResourceFleet | null
  picks: ResourceFleetPick[]
  /** A worker or pool picked within that fleet; null shows the coordinator itself. */
  pick: ResourceFleetPick | null
  choosePick: (key: string) => void
  repos: UnifiedProjectGroup[]
  notice: string | null
}

function workerRows(
  t: Translate,
  pick: Extract<ResourceFleetPick, { kind: 'worker' }>,
  state: FleetWorkerMemoryState
): Pick<ResourceFleetPickView, 'repos' | 'notice'> {
  switch (state.kind) {
    case 'sampled':
      return {
        repos: fleetWorkerProjectGroups(pick.key, state.worktrees, (n) =>
          t('resourceManager.fleet.terminal', 'Terminal {{n}}', { n })
        ),
        notice: null
      }
    case 'old':
      return {
        repos: [],
        notice: t('resourceManager.fleet.needsUpdate', 'Per-workspace data needs Orca update')
      }
    case 'error':
      return { repos: [], notice: state.message }
    case 'loading':
      return { repos: [], notice: t('resourceManager.fleet.loading', 'Reading usage…') }
  }
}

/** The shown machine's fleet and the worker or pool last picked in it in this window. */
export function useResourceFleetPick(
  open: boolean,
  shownHostId: ExecutionHostId | null
): ResourceFleetPickView {
  const t = useTranslate()
  const fleets = useResourceFleets(open)
  const fleet =
    fleets.find((candidate) => fleetCoordinatorHostId(candidate) === shownHostId) ?? null
  const picks = useMemo(() => resourceFleetPicks(fleet ? [fleet] : []), [fleet])
  const [choice, choosePick] = useWindowHostChoice('orca.statusBar.resources.fleetPick')
  const pick = picks.find((candidate) => candidate.key === choice) ?? null
  const worker = pick?.kind === 'worker' ? pick : null
  const memory = useFleetWorkerMemory(
    worker?.fleet.ref.target ?? null,
    worker?.host.environmentId ?? null
  )
  const rows: Pick<ResourceFleetPickView, 'repos' | 'notice'> = worker
    ? workerRows(t, worker, memory)
    : pick?.kind === 'pool'
      ? {
          repos: [],
          notice: t('resourceManager.fleet.pickPod', 'Pick a pod to see its workspaces.')
        }
      : { repos: [], notice: null }
  return { fleet, picks, pick, choosePick, ...rows }
}
