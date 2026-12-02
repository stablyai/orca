// What a Waiting item waits on, in Activity where the move to Waiting is: the Needs you card's calm
// sibling, on the comment card's surface with no tag and nothing to answer. Once the item moves on,
// that move reads as a plain line again.
import { useTranslate } from '@/i18n/use-translate'
import { BotItemActivityCard } from './BotItemActivityCard'
import { BotItemStatusIcon } from './BotItemStatusIcon'

export function BotItemWaitCard({ text, at }: { text: string; at: number }): React.JSX.Element {
  const t = useTranslate()
  const title = t('bots.items.activity.waitingOn', 'Waiting on')
  return (
    <BotItemActivityCard
      role="article"
      aria-label={title}
      avatar={
        <span className="flex size-5 shrink-0 items-center justify-center">
          <BotItemStatusIcon status="waiting" />
        </span>
      }
      name={title}
      at={at}
    >
      <p className="min-w-0 text-[13px] leading-[19px] text-foreground [overflow-wrap:anywhere]">
        {text}
      </p>
    </BotItemActivityCard>
  )
}
