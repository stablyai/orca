import type React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Suspense } from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { openBotHomeFileTab } from '@/components/settings/bots/bot-home-file-open'
import { useBotHome } from '@/components/settings/bots/use-bot-home-file'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'

const MemoryBody = lazyWithRetry(
  () =>
    import('@/components/settings/bots/BotSoulAndMemoryBodies').then((module) => ({
      default: module.BotMemoryBody
    })),
  { reloadKey: 'quibo-bot-memory' }
)
const TopicFiles = lazyWithRetry(
  () =>
    import('@/components/bots/settings-view/BotMemoryTopicFiles').then((module) => ({
      default: module.BotMemoryTopicFiles
    })),
  { reloadKey: 'quibo-bot-memory-topics' }
)

/** Orca's own memory editor: its computer applies each change, so newer text is never overwritten. */
export function QuiboBotMemorySheet({
  bot,
  onClose,
  onOpenedAsFile
}: {
  bot: Bot
  onClose: () => void
  onOpenedAsFile: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const home = useBotHome(bot)
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        data-testid="quibo-bot-memory"
        className="dark w-full"
        style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}
      >
        <SheetHeader>
          <SheetTitle>
            <span className="block truncate pr-8">
              {t('quibo.shell.agents.memoryTitle', '{{name}}’s memory', { name: bot.name })}
            </span>
          </SheetTitle>
          <SheetDescription>
            {t(
              'quibo.shell.agents.memoryHint',
              'What it keeps in MEMORY.md and reads in every chat.'
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 scrollbar-sleek">
          {home ? (
            <Suspense fallback={<DelayedLoadingStatus label={t('common.loading', 'Loading…')} />}>
              <MemoryBody
                bot={bot}
                home={home}
                onOpenAsFile={() => {
                  onClose()
                  openBotHomeFileTab(bot, home, 'MEMORY.md')
                  onOpenedAsFile()
                }}
              >
                <TopicFiles bot={bot} home={home} />
              </MemoryBody>
            </Suspense>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t(
                'quibo.shell.agents.memoryUnavailable',
                'Its folder is not loaded, so its memory cannot be read now.'
              )}
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
