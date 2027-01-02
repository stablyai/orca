import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { isFirstShowing, useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { trackPromoCard } from '@/lib/notifications/promo-card-telemetry'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import {
  FEATURE_TIPS,
  type FeatureTip,
  type FeatureTipId
} from '#shared/feature-education/feature-tips'
import {
  trackChatUiFeatureTipExposure,
  trackChatUiFeatureTipShown,
  trackCmdJPaletteFeatureTipShown,
  trackOrcaCliFeatureTipShown
} from '@/components/feature-tips/feature-tip-telemetry'

const ChatUiHereCornerCard = lazy(() =>
  import('@/components/feature-tips/ChatUiHereCornerCard').then((module) => ({
    default: module.ChatUiHereCornerCard
  }))
)
const FeatureTipCornerCard = lazy(() =>
  import('@/components/feature-tips/FeatureTipCornerCard').then((module) => ({
    default: module.FeatureTipCornerCard
  }))
)

function trackShown(id: FeatureTipId): void {
  if (id !== 'chat-ui-here') {
    if (!isFirstShowing(id)) {
      return
    }
    trackPromoCard(id, 'shown')
  }
  if (id === 'orca-cli') {
    trackOrcaCliFeatureTipShown('app_open')
  } else if (id === 'cmd-j-palette') {
    trackCmdJPaletteFeatureTipShown('app_open')
  } else if (id === 'chat-ui-here') {
    const { chatUiLaunchTipVariant, settings } = useAppStore.getState()
    if (chatUiLaunchTipVariant && trackChatUiFeatureTipExposure(chatUiLaunchTipVariant, settings)) {
      trackChatUiFeatureTipShown(chatUiLaunchTipVariant)
    }
  }
}

/** One card per tip, each with its own place in line; seen once answered, so a card nobody saw is not lost. */
export function FeatureTipCornerCards({
  dueTipIds
}: {
  dueTipIds: readonly FeatureTipId[]
}): React.JSX.Element {
  return (
    <>
      {FEATURE_TIPS.map((tip) => (
        <FeatureTipTurn key={tip.id} tip={tip} due={dueTipIds.includes(tip.id)} />
      ))}
    </>
  )
}

function FeatureTipImpression({ id }: { id: FeatureTipId }): null {
  useEffect(() => trackShown(id), [id])
  return null
}

function FeatureTipTurn({ tip, due }: { tip: FeatureTip; due: boolean }): React.JSX.Element | null {
  // Using Chat UI from its card ends the tip, but the card still has to say what changed.
  const [answering, setAnswering] = useState(false)
  const shown = useCornerCardTurn(tip.id, due || answering)
  if (!shown && !answering) {
    return null
  }
  const close = (): void => {
    setAnswering(false)
    appStoreActions.markFeatureTipsSeen([tip.id])
  }
  const { id } = tip
  return (
    <Suspense fallback={null}>
      <FeatureTipImpression id={id} />
      {id === 'chat-ui-here' ? (
        <ChatUiHereCornerCard onAnsweringChange={setAnswering} onClose={close} />
      ) : (
        <FeatureTipCornerCard
          tip={tip}
          onShowMe={() => {
            trackPromoCard(id, 'accepted')
            close()
            appStoreActions.openModal('feature-tips', { source: 'app_open', tipId: id })
          }}
          onDismiss={() => {
            trackPromoCard(id, 'dismissed')
            close()
          }}
        />
      )}
    </Suspense>
  )
}
