// Compact summary strip and role badges for a bot home's Files tab.
import { FolderClock, Pin } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import type { Bot } from '#shared/bot-types'
import type { BotHomeEntryRole } from '#shared/bots/temp-files/bot-temp-files'
import type { BotHomeFilesSummary } from '../tree/bot-home-file-grouping'

export function BotHomeRoleBadge({ role }: { role: BotHomeEntryRole }): React.JSX.Element {
  const t = useTranslate()
  if (role === 'pinned') {
    return (
      <span className="ml-auto flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground">
        <Pin
          aria-label={t('fileExplorer.botHome.pinnedBadge', 'Pinned')}
          className="size-2.5 shrink-0"
        />
        {t('fileExplorer.botHome.pinnedBadge', 'Pinned')}
      </span>
    )
  }
  if (role === 'home') {
    return (
      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground/70">
        {t('fileExplorer.botHome.homeBadge', 'Home')}
      </span>
    )
  }
  return (
    <span className="ml-auto shrink-0 text-[10px] text-muted-foreground/60">
      {t('fileExplorer.botHome.otherBadge', 'Other')}
    </span>
  )
}

export function BotHomeFilesBar({
  bot,
  summary,
  readOnly
}: {
  bot: Bot
  summary: BotHomeFilesSummary
  readOnly: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-slot="bot-home-files-bar"
      className="flex min-w-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1 text-[11px] text-muted-foreground"
    >
      <span className="truncate">
        {summary.pinnedCount > 0
          ? t(
              'fileExplorer.botHome.summaryWithPinned',
              'Home {{home}} · Pinned {{pinned}} · Other {{other}}',
              {
                home: summary.homeCount,
                pinned: summary.pinnedCount,
                other: summary.otherCount
              }
            )
          : t('fileExplorer.botHome.summary', 'Home {{home}} · Other {{other}}', {
              home: summary.homeCount,
              other: summary.otherCount
            })}
      </span>
      {!readOnly ? (
        <Button
          variant="ghost"
          size="xs-compact"
          className="shrink-0"
          onClick={() => openBotSettings(bot, 'temp-files')}
        >
          <FolderClock className="size-3" />
          {t('fileExplorer.botHome.cleanupAction', 'Clean up…')}
        </Button>
      ) : null}
    </div>
  )
}
