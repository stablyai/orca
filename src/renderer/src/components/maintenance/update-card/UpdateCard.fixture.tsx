import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { TooltipProvider } from '../../ui/tooltip'
import { NotificationCardStack } from '../../notifications/NotificationCardStack'
import { UpdateCard } from './UpdateCard'

const cardFixture = (updateStatus: UpdateStatus) =>
  defineFixture({
    width: 1280,
    store: {
      updateStatus,
      updateChangelog: null,
      updateCardCollapsed: false,
      dismissedUpdateVersion: null
    },
    render: () => (
      <TooltipProvider>
        {/* The stack is fixed to the window; the transform keeps it inside this frame. */}
        <div className="h-[868px] transform-gpu">
          <NotificationCardStack>
            <UpdateCard />
          </NotificationCardStack>
        </div>
      </TooltipProvider>
    )
  })

export const available = cardFixture({ state: 'available', version: '1.4.246', changelog: null })

export const ready = cardFixture({ state: 'downloaded', version: '1.4.246' })

export const linuxPackage = cardFixture({
  state: 'error',
  message: 'Install the downloaded package manually.',
  recovery: {
    kind: 'linux-package-install',
    packageType: 'deb',
    reason: 'manual-install-required',
    version: '1.4.246'
  }
})
