import { defineFixture } from '../../../component-fixtures/component-fixture'
import { WslBridgeRemovalNoticeCard } from './WslBridgeRemovalNotices'

const notice = (cohort: 'declined' | 'switch-off', projects: number, wslBridgeOffline: boolean) =>
  defineFixture({
    width: 280,
    store: { wslBridgeOffline },
    render: () => (
      <WslBridgeRemovalNoticeCard
        notice={{ distro: 'Ubuntu', projects, cohort, key: `Ubuntu:${cohort}` }}
      />
    )
  })

export const declinedOne = notice('declined', 1, true)
export const declinedMany = notice('declined', 3, false)
export const switchOffOne = notice('switch-off', 1, false)
export const switchOffMany = notice('switch-off', 3, false)
