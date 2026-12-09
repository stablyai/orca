import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NotificationCardStack } from '../../notifications/NotificationCardStack'
import { UpdateCard } from './UpdateCard'

export const available = defineFixture({
  width: 1280,
  store: {
    updateStatus: { state: 'available', version: '1.4.246', changelog: null },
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

// An AppImage-marked copy with no $APPIMAGE (e.g. a distro repackage of the extracted tree).
export const appImageNotReplaceable = defineFixture({
  width: 1280,
  store: {
    updateStatus: {
      state: 'available',
      version: '1.4.281-rc.12',
      changelog: null,
      externallyManaged: true,
      externallyManagedReason: 'appimage-not-replaceable'
    },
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

// The main window's minimum width.
export const appImageNotReplaceableNarrow = defineFixture({ ...appImageNotReplaceable, width: 600 })
