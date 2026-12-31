import type { UpdateStatus } from '#shared/updater/update-status-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NotificationCardStack } from '../../notifications/NotificationCardStack'
import { UpdateCard } from './UpdateCard'

const card = (updateStatus: UpdateStatus) =>
  defineFixture({
    width: 1280,
    store: {
      updateStatus,
      updateChangelog: null,
      updateCardCollapsed: false,
      dismissedUpdateVersion: null,
      updateReassuranceSeen: true
    },
    render: () => (
      <div className="h-[868px]">
        <NotificationCardStack>
          <UpdateCard />
        </NotificationCardStack>
      </div>
    )
  })

export const available = card({ state: 'available', version: '1.4.246', changelog: null })
export const selfBuilt = card({
  state: 'available',
  version: '1.4.246',
  changelog: null,
  selfBuilt: true
})
