import { NotificationCardStack } from '@/components/notifications/NotificationCardStack'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { BotWorkIntroCard } from './BotWorkIntroCard'

const noop = (): void => {}

/** Over a chat, where the card must stand out. */
export const card = defineFixture({
  width: 760,
  render: () => (
    // A transform makes the frame the containing block, so the fixed stack lands inside the shot.
    <div className="relative h-[520px] bg-background [transform:translateZ(0)]">
      <div className="space-y-4 p-8 text-sm text-foreground">
        {Array.from({ length: 12 }, (_, line) => (
          <p key={line}>The login test passes now, and the change is ready for you to review.</p>
        ))}
      </div>
      <NotificationCardStack>
        <BotWorkIntroCard onOpenSettings={noop} onDismiss={noop} />
      </NotificationCardStack>
    </div>
  )
})
