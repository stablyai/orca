import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NotificationCardStack } from '../../notifications/NotificationCardStack'
import { AppRailIntroCard } from './AppRailIntroCard'
import { AppRailIntroPreviewBar } from './AppRailIntroPreviewBar'

// A transform makes the frame the containing block, so the fixed surfaces land inside the shot.
const FRAME = 'relative bg-background [transform:translateZ(0)]'

export const card = defineFixture({
  width: 420,
  render: () => (
    <div className={`${FRAME} h-[470px]`}>
      <NotificationCardStack>
        <AppRailIntroCard onPreview={() => {}} onDismiss={() => {}} />
      </NotificationCardStack>
    </div>
  )
})

export const previewBar = defineFixture({
  width: 760,
  render: () => (
    <div className={`${FRAME} h-[90px]`}>
      <AppRailIntroPreviewBar onKeep={async () => {}} onGoBack={() => {}} />
    </div>
  )
})
