import { View } from 'react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileWorkerJoin } from './use-mobile-worker-join'
import type { WorkerJoinSheets } from './worker-join-sheet-state'
import { joinablePoolRowValue } from '../../../src/shared/orchestration/fleet-dashboard/worker-join-display'

/** Joinable pools on the Pools tab: create one, or open one's details to copy. */
export function MobileJoinablePools({
  join,
  sheets
}: {
  join: MobileWorkerJoin
  sheets: WorkerJoinSheets
}) {
  const t = useMobileTranslation()
  const pools = join.pools ?? []
  return (
    <View>
      <SectionHeader title={t('fleet.join.card.joinablePools', 'Joinable pools')} />
      <ListGroup>
        <ListRow
          title={t('fleet.join.createPool', 'Create joinable pool…')}
          accent
          onPress={() => sheets.open({ kind: 'createPool' })}
        />
        {pools.map((details) => (
          <ListRow
            key={details.pool.name}
            title={details.pool.name}
            subtitle={
              details.needsHelmUpgrade?.length
                ? `${details.pool.namespace} · ${t('fleet.join.card.needsHelm', 'Needs helm upgrade')}`
                : details.pool.namespace
            }
            value={joinablePoolRowValue(t, details)}
            navigates
            onPress={() => sheets.open({ kind: 'pool', details })}
          />
        ))}
      </ListGroup>
    </View>
  )
}
