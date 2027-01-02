import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { waitForCard } from '../../component-fixtures/wait-for-card'
import { useCornerCards, type CornerCardId } from '@/lib/notifications/corner-card-turns'
import type { FeatureTipId } from '#shared/feature-education/feature-tips'
import { AppNotificationCards } from './AppNotificationCards'

const store = {
  persistedUIReady: true,
  chatUiLaunchTipVariant: 'chat-ui-off' as const,
  settings: getDefaultSettings('/home/fixture')
}

/** Skips the three-minute break a promotion waits for. */
function skipToFirstTurn(id: CornerCardId): void {
  useCornerCards.setState({ current: id, waiting: new Set([id]), orcaUpdateShowing: false })
}

// A transform makes the frame the containing block, so the fixed stack lands inside the shot.
const cards = (dueFeatureTipIds: readonly FeatureTipId[]) => (
  <div className="relative h-[620px] bg-background [transform:translateZ(0)]">
    <AppNotificationCards
      activeView="terminal"
      shouldMountUpdateCard
      nudgesAllowed={false}
      dueFeatureTipIds={dueFeatureTipIds}
      onboardingClosedAt={1}
    />
  </div>
)

/** A promotion has the corner when Orca's update arrives: only the update shows. */
export const updateOverPromotion = defineFixture({
  width: 1000,
  store: {
    ...store,
    updateStatus: { state: 'available', version: '1.4.328', changelog: null },
    updateReassuranceSeen: false
  },
  setup: () => skipToFirstTurn('chat-ui-here'),
  interact: waitForCard,
  render: () => cards(['chat-ui-here', 'orca-cli'])
})

/** Several tips are due and one has its turn. */
export const tip = defineFixture({
  width: 1000,
  store,
  setup: () => skipToFirstTurn('agent-session-search'),
  interact: waitForCard,
  render: () => cards(['agent-session-search', 'orca-cli', 'voice-dictation'])
})

export const shortcutTip = defineFixture({
  width: 1000,
  store,
  setup: () => skipToFirstTurn('cmd-j-palette'),
  interact: waitForCard,
  render: () => cards(['cmd-j-palette'])
})
