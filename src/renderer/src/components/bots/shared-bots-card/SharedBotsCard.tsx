import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { IntroCardFrame } from '@/components/ui/IntroCardFrame'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { shareLevelName } from '../team-share/bot-team-share-people'

const HEADING_ID = 'shared-bots-card-heading'
const BLUE = 'from-blue-100 to-blue-300 text-blue-900'
const ORANGE = 'from-orange-100 to-orange-300 text-orange-900'
const VIOLET = 'from-violet-100 to-violet-300 text-violet-900'

type PictureRow = { initial: string; tone: string; name: string; level: string }

/** A small piece of the People list with made-up people, so it is nobody's real list. */
function PeoplePicture({
  rows,
  choosable
}: {
  rows: readonly PictureRow[]
  choosable: boolean
}): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      className="rounded-t-xl bg-linear-to-b from-[color-mix(in_srgb,var(--foreground)_3%,var(--notice-surface))] to-[color-mix(in_srgb,var(--foreground)_8%,var(--notice-surface))] px-10 py-6"
    >
      <div className="rounded-xl border border-(--notice-border)/40 bg-(--notice-surface) shadow-floating">
        {rows.map(({ initial, tone, name, level }) => (
          <div
            key={initial}
            className="flex h-11 items-center gap-2.5 border-t border-(--notice-border)/40 px-3.5 first:border-t-0"
          >
            <span
              className={cn(
                'flex size-[26px] shrink-0 items-center justify-center rounded-full bg-linear-to-br text-[11px] font-semibold',
                tone
              )}
            >
              {initial}
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{name}</span>
            <span className="text-xs text-muted-foreground">{level}</span>
            {choosable ? <ChevronDown className="-ml-1 size-3 text-muted-foreground" /> : null}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Says once that shared bots have levels now. `onChoose`: for the owner, who picks them; without it,
 *  for a Member. */
export function SharedBotsCard({
  onChoose,
  onDismiss
}: {
  onChoose?: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const rows = onChoose
    ? [
        { initial: 'B', tone: BLUE, name: 'Ben', level: shareLevelName(t, 'member') },
        { initial: 'L', tone: ORANGE, name: 'Lea', level: shareLevelName(t, 'admin') }
      ]
    : [
        {
          initial: 'B',
          tone: BLUE,
          name: t('bots.whoCanAsk.you', 'You'),
          level: shareLevelName(t, 'member')
        },
        { initial: 'M', tone: VIOLET, name: 'Maya', level: t('bots.teamShare.owner', 'Owner') }
      ]
  return (
    <IntroCardFrame
      headingId={HEADING_ID}
      closeLabel={t('bots.sharedBotsCard.dismiss', 'Dismiss')}
      onClose={onDismiss}
    >
      <PeoplePicture rows={rows} choosable={onChoose !== undefined} />
      <div className="px-[18px] pt-4 pb-4">
        <h2
          id={HEADING_ID}
          className="text-base leading-snug font-semibold tracking-[-0.02em] text-balance"
        >
          {t('bots.sharedBotsCard.title', 'Shared bots now have permissions')}
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-pretty text-(--notice-description)">
          {onChoose
            ? t('bots.sharedBotsCard.line', 'Choose who can see every chat and change the bot.')
            : t(
                'bots.sharedBotsCard.memberLine',
                "You now see only your own chats. The bot's owner can give you more access."
              )}
        </p>
        {onChoose ? (
          <div className="mt-3.5 flex justify-end">
            <Button size="sm-notice" onClick={onChoose}>
              {t('bots.sharedBotsCard.choose', 'Choose')}
            </Button>
          </div>
        ) : null}
      </div>
    </IntroCardFrame>
  )
}
