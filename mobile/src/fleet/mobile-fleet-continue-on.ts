import { PlayCircle } from 'lucide-react-native'
import type { FleetHostWorker } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { FleetTranslate } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import type { MobileFleetActions } from './use-mobile-fleet-actions'
import { fleetContinueOnLabel } from '../../../src/shared/orchestration/fleet-dashboard/fleet-worker-text'

/** "Continue on <account>" for a worker its account's usage limit stopped, when another has room. */
export function continueOnActions(
  t: FleetTranslate,
  worker: FleetHostWorker,
  actions: Pick<MobileFleetActions, 'continueOn'>
): { label: string; icon: typeof PlayCircle; closeBeforePress: true; onPress: () => void }[] {
  const target = worker.account?.continueOn
  const accountId = target?.accountId
  return target && accountId
    ? [
        {
          label: fleetContinueOnLabel(t, target),
          icon: PlayCircle,
          closeBeforePress: true,
          onPress: () => void actions.continueOn(worker, accountId)
        }
      ]
    : []
}
