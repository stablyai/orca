import { useTranslate } from '@/i18n/use-translate'

export function BotItemNeedsYouTag(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-agent-question/12 px-2 py-px text-2xs font-semibold leading-4 text-agent-question-text">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-agent-question" />
      {t('bots.items.status.needsYou', 'Needs you')}
    </span>
  )
}
