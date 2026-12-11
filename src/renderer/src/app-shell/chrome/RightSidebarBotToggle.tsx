import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useBotNeedsYouCount, useBotNow } from '../../components/bots/use-bot-now'

type BotWorkspace = NonNullable<Parameters<typeof useBotNow>[0]>

export function RightSidebarBotToggle({
  bot,
  shortcutLabel,
  onToggle
}: {
  bot: BotWorkspace
  shortcutLabel: string
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const needsYou = useBotNeedsYouCount(bot, useBotNow(bot))
  const needsYouLabel =
    needsYou > 0
      ? t('bots.panel.showNeedYou', 'Show panel · {{count}} need you', {
          count: needsYou,
          defaultValue_one: 'Show panel · {{count}} needs you'
        })
      : null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          className="sidebar-toggle relative mr-2"
          onClick={onToggle}
          {...keepPaneFocusPressProps}
          aria-label={needsYouLabel ?? t('auto.App.9e0b441a91', 'Toggle right sidebar')}
        >
          <SidebarToggleIcon side="right" size={16} />
          {needsYouLabel ? (
            <span
              aria-hidden
              className="absolute -right-0.5 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-agent-question px-1 text-3xs font-semibold leading-none text-white tabular-nums ring-2 ring-background"
            >
              {needsYou}
            </span>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {needsYouLabel ??
          t('auto.App.c184e056de', 'Toggle right sidebar ({{value0}})', {
            value0: shortcutLabel
          })}
      </TooltipContent>
    </Tooltip>
  )
}
