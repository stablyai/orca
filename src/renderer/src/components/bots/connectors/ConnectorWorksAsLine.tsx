// The one line under a connector page's header that says under whose name the bot works there.
import React from 'react'
import { Button } from '@/components/ui/button'
import { BotHowToAsk } from './BotHowToAsk'

export function ConnectorWorksAsLine({
  text,
  warning = false,
  onAction,
  actionDisabled = false,
  error = null
}: {
  /** Translated. Text to type is in <code>, and what `onAction` does in <action>. */
  text: string
  warning?: boolean
  onAction?: () => void
  actionDisabled?: boolean
  /** Why the action didn't work. */
  error?: string | null
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-start gap-1.5 text-xs leading-5 text-muted-foreground">
      {warning ? (
        <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-status-warning" aria-hidden />
      ) : null}
      <p className="min-w-0 break-words">
        <BotHowToAsk
          text={text}
          action={
            <Button
              variant="link"
              size="inlineText"
              disabled={actionDisabled}
              onClick={() => onAction?.()}
            />
          }
        />
        {error ? (
          <span role="alert" className="block text-destructive">
            {error}
          </span>
        ) : null}
      </p>
    </div>
  )
}
