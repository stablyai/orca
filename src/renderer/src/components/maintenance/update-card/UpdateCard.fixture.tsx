import type { KeepChangesSnapshot } from '#shared/updater/keep-changes-update'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { waitForCard } from '@/component-fixtures/wait-for-card'
import { NotificationCardStack } from '@/components/notifications/NotificationCardStack'
import { UpdateCard } from './UpdateCard'

const card = (updateStatus: UpdateStatus, keepChangesUpdate: KeepChangesSnapshot | null = null) =>
  defineFixture({
    width: 1280,
    store: {
      updateStatus,
      keepChangesUpdate,
      updateChangelog: null,
      updateCardCollapsed: false,
      dismissedUpdateVersion: null,
      updateReassuranceSeen: true
    },
    interact: waitForCard,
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
export const keepChanges = card(
  { state: 'available', version: '1.4.246', changelog: null, selfBuilt: true },
  { status: { phase: 'idle' }, previousVersion: null }
)
