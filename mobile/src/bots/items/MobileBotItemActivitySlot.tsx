import { useState, type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react-native'
import type { BotItem } from '#shared/bots/items/bot-items'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileBotItemWaitLine } from './MobileBotItemLastLine'
import type { PhoneBotItemView } from './use-phone-bot-item-view'

/** Activity's place on an item drawn from its row: a wait or a failure there, then the Activity fades in. */
export function MobileBotItemActivitySlot({
  view,
  hostName,
  pending,
  wait,
  children
}: {
  view: Pick<PhoneBotItemView, 'fromRow' | 'failed' | 'retry'>
  hostName: string
  /** Comments on their way, which show whether or not the Activity is read. */
  pending: ReactNode
  /** What the item waits on: known from its row, so it shows like them. */
  wait: BotItem['wait']
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const [arrives] = useState(view.fromRow)
  if (!view.fromRow) {
    return <ArrivalFade animate={arrives}>{children}</ArrivalFade>
  }
  return (
    <>
      {view.failed ? (
        <MobileStateView
          icon={CircleAlert}
          title={t('bots.items.open.noAnswer', '{{host}} didn’t answer.', { host: hostName })}
          action={{ label: t('bots.items.retry', 'Retry'), onPress: view.retry }}
        />
      ) : (
        <MobileStateView loading title={t('bots.activity.loading', 'Loading activity…')} />
      )}
      {wait ? <MobileBotItemWaitLine wait={wait} /> : null}
      {pending}
    </>
  )
}
