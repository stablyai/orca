import React, { useState } from 'react'
import { Pause } from 'lucide-react'
import { toast } from 'sonner'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { botErrorMessage } from './bot-presentation'

/** Across the top of a paused bot's page until it is resumed. */
export function BotPausedBanner({
  bot,
  ...rest
}: { bot: Bot } & React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  const t = useTranslate()
  const [resuming, setResuming] = useState(false)
  const resume = (): void => {
    setResuming(true)
    updateBot(bot, { paused: false })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setResuming(false))
  }
  return (
    <div
      role="status"
      data-bot-paused-banner=""
      {...rest}
      className="flex shrink-0 items-center gap-2.5 border-b border-status-warning-border bg-status-warning-background py-1.5 pr-2 pl-3 text-xs"
    >
      <Pause className="size-4 shrink-0 text-status-warning" aria-hidden="true" />
      <p className="min-w-0 flex-1 font-medium text-foreground">
        {t('bots.paused.banner', 'Paused. Nothing runs for you until you turn it back on.')}
      </p>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="relative"
        aria-busy={resuming}
        disabled={resuming}
        onClick={resume}
      >
        <span
          className={resuming ? 'opacity-0 transition-opacity delay-200 duration-0' : undefined}
        >
          {t('bots.paused.resume', 'Resume')}
        </span>
        {resuming ? (
          <span className="absolute inline-flex transition-opacity delay-200 duration-0 starting:opacity-0">
            <LoadingSpinner className="size-3.5" />
          </span>
        ) : null}
      </Button>
    </div>
  )
}
