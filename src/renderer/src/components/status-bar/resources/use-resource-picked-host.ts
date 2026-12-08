import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { selectActiveUsageHostId } from '../host-usage/host-usage-active-host'
import { useWindowHostChoice } from '../host-picker/use-window-host-choice'
import type { ResourceHostGroup } from './workspace-attribution/resource-host-groups'
import {
  fleetCoordinatorHostId,
  fleetOfPick,
  isFleetPickKey,
  type ResourceFleetPick,
  type ResourceHostKey
} from './fleet/resource-fleet-picks'
import type { ResourceFleet } from './fleet/use-resource-fleets'
import { useFleetWorkerMemory, type FleetWorkerMemoryState } from './fleet/use-fleet-worker-memory'
import { fleetWorkerHostGroup } from './fleet/resource-fleet-host-group'
import type { Translate } from '@/i18n/use-translate'

function workerGroup(
  t: Translate,
  pick: Extract<ResourceFleetPick, { kind: 'worker' }>,
  state: FleetWorkerMemoryState
): ResourceHostGroup {
  const empty = { hostId: pick.key, label: pick.host.name, repos: [] }
  switch (state.kind) {
    case 'sampled':
      return fleetWorkerHostGroup(pick.key, pick.host.name, state.worktrees, (n) =>
        t('resourceManager.fleet.terminal', 'Terminal {{n}}', { n })
      )
    case 'old':
      return {
        ...empty,
        notice: {
          status: 'update-required',
          reason: t('resourceManager.fleet.needsUpdate', 'Per-workspace data needs Orca update')
        }
      }
    case 'error':
      return { ...empty, notice: { status: 'unreachable', reason: state.message } }
    case 'loading':
      return {
        ...empty,
        notice: { status: 'note', reason: t('resourceManager.fleet.loading', 'Reading usage…') }
      }
  }
}

/** The host the Resources popover shows: the one last picked in this window while it is still
 *  listed (a host with workspaces, a fleet coordinator, or one of its workers or pools), else the
 *  focused workspace's host, else this computer. */
export function useResourcePickedHost(
  groups: readonly ResourceHostGroup[],
  fleets: readonly ResourceFleet[],
  picks: readonly ResourceFleetPick[]
): {
  hostGroup: ResourceHostGroup | null
  selectedHostId: ResourceHostKey
  chooseHost: (hostId: ResourceHostKey) => void
  isLocal: boolean
  pick: ResourceFleetPick | null
  fleet: ResourceFleet | null
} {
  const t = useTranslate()
  const [choice, chooseHost] = useWindowHostChoice('orca.statusBar.resources.host')
  const focused = useAppStore(selectActiveUsageHostId)
  const has = (hostId: string | null): hostId is ResourceHostKey =>
    hostId !== null &&
    (groups.some((group) => group.hostId === hostId) ||
      picks.some((pick) => pick.key === hostId) ||
      fleets.some((fleet) => fleetCoordinatorHostId(fleet) === hostId))
  const selectedHostId = has(choice) ? choice : has(focused) ? focused : LOCAL_EXECUTION_HOST_ID
  const pick = isFleetPickKey(selectedHostId)
    ? (picks.find((p) => p.key === selectedHostId) ?? null)
    : null
  const worker = pick?.kind === 'worker' ? pick : null
  // A re-read snapshot makes new picks; ask again only for another worker.
  const coordinator = worker?.fleet.ref.target ?? null
  const workerId = worker?.host.environmentId ?? null
  const asked = useMemo(
    () => (coordinator && workerId ? { coordinator, host: workerId } : null),
    [coordinator, workerId]
  )
  const memory = useFleetWorkerMemory(asked)
  return {
    hostGroup: worker
      ? workerGroup(t, worker, memory)
      : pick?.kind === 'pool'
        ? {
            hostId: pick.key,
            label: pick.name,
            repos: [],
            notice: {
              status: 'note',
              reason: t('resourceManager.fleet.pickPod', 'Pick a pod to see its workspaces.')
            }
          }
        : (groups.find((group) => group.hostId === selectedHostId) ?? null),
    selectedHostId,
    chooseHost,
    isLocal: selectedHostId === LOCAL_EXECUTION_HOST_ID,
    pick,
    fleet: fleetOfPick(selectedHostId, fleets, picks)
  }
}
