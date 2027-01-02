import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NotificationCardStack } from '../../../notifications/NotificationCardStack'
import { ClaudeThemeSyncOfferCard } from './ClaudeThemeSyncOfferCard'

export const offer = defineFixture({
  width: 420,
  render: () => (
    <div className="relative h-[260px] bg-background [transform:translateZ(0)]">
      <NotificationCardStack>
        <ClaudeThemeSyncOfferCard onAnswer={() => {}} />
      </NotificationCardStack>
    </div>
  )
})
