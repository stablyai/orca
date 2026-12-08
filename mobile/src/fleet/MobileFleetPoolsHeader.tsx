import { useState } from 'react'
import { Network } from 'lucide-react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { joinLinkIsActive } from '../../../src/shared/orchestration/fleet-dashboard/worker-join-display'
import type { MobileWorkerJoin } from './use-mobile-worker-join'
import type { WorkerJoinSheets } from './worker-join-sheet-state'
import type { FleetCoordinatorChoice } from './use-fleet-coordinator-choices'

/** The Pools tab's top: which coordinator it shows (another opens its own Fleet), and
 *  Register worker with the join links minted so far. */
export function MobileFleetPoolsHeader({
  hostName,
  others,
  onOpenCoordinator,
  join,
  sheets,
  nowMs
}: {
  hostName: string
  others: FleetCoordinatorChoice[]
  onOpenCoordinator: (choice: FleetCoordinatorChoice) => void
  join: MobileWorkerJoin | null
  sheets: WorkerJoinSheets | null
  nowMs: number
}) {
  const t = useMobileTranslation()
  const [picking, setPicking] = useState(false)
  const links = join?.links ?? []
  return (
    <>
      <SectionHeader first title={t('fleet.pools.coordinator', 'Coordinator')} />
      <ListGroup>
        <ListRow
          title={hostName}
          navigates={others.length > 0}
          onPress={others.length > 0 ? () => setPicking(true) : undefined}
        />
        {sheets ? (
          <ListRow
            title={t('fleet.register.title', 'Register worker')}
            accent
            onPress={() => sheets.open({ kind: 'register' })}
          />
        ) : null}
        {sheets && links.length > 0 ? (
          <ListRow
            title={t('fleet.join.links.title', 'Join links ({{active}} active of {{n}})', {
              active: links.filter((link) => joinLinkIsActive(link, nowMs)).length,
              n: links.length
            })}
            navigates
            onPress={() => sheets.open({ kind: 'links' })}
          />
        ) : null}
      </ListGroup>
      <ActionSheetModal
        visible={picking}
        title={t('fleet.pools.coordinator', 'Coordinator')}
        onClose={() => setPicking(false)}
        actions={others.map((choice) => ({
          label: choice.name,
          icon: Network,
          onPress: () => onOpenCoordinator(choice)
        }))}
      />
    </>
  )
}
