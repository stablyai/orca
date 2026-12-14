// Which of a bot's Feishu/Lark apps its own messages go through: a person's explicit choice, shown
// on every app card so a bot bound to several apps is never left with an implicit sender.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import {
  larkProactiveAppName,
  preferredLarkApp
} from '../../../../../shared/lark/lark-proactive-app'
import { BotConnectorSection } from '../bot-connector-people'

export function BotLarkPreferredApp({
  bot,
  app
}: {
  bot: Bot
  app: BotLarkApp
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const preferred = preferredLarkApp(bot)
  const isPreferred = bot.preferredLarkAppId === app.appId
  const preferredGone = Boolean(bot.preferredLarkAppId) && preferred === null
  const otherPreferred = preferred && preferred.appId !== app.appId ? preferred : null

  const makePreferred = async (): Promise<void> => {
    setSaving(true)
    try {
      await updateBot(bot, { preferredLarkAppId: app.appId })
      toast.success(t('bots.lark.preferred.saved', 'Preferred Feishu / Lark app saved.'))
    } catch (error: unknown) {
      toast.error(
        t('bots.lark.preferred.saveFailed', 'Could not save the preferred app. Try again.')
      )
      console.warn('[bots] saving the preferred Feishu / Lark app failed', error)
    } finally {
      setSaving(false)
    }
  }

  return (
    <BotConnectorSection title={t('bots.lark.preferred.title', 'Proactive messages')}>
      <div className="mb-3 space-y-2 text-xs leading-5 text-muted-foreground">
        <p className="text-foreground" data-testid="lark-app-identity">
          {t('bots.lark.preferred.thisApp', 'This app: {{name}}', {
            name: larkProactiveAppName(app, bot.name)
          })}
          <span className="text-muted-foreground"> · {app.appId}</span>
        </p>
        {isPreferred ? (
          <p className="text-foreground" data-testid="lark-preferred-badge">
            {t(
              'bots.lark.preferred.isPreferred',
              'Preferred: scheduled results and orca feishu post go through this app.'
            )}
          </p>
        ) : (
          <p data-testid="lark-preferred-other">
            {otherPreferred
              ? t(
                  'bots.lark.preferred.usesOther',
                  'Scheduled results and orca feishu post go through {{name}}.',
                  {
                    name: larkProactiveAppName(otherPreferred, bot.name)
                  }
                )
              : preferredGone
                ? t(
                    'bots.lark.preferred.missing',
                    'The preferred app ({{appId}}) is no longer connected. Choose a preferred app below.',
                    { appId: bot.preferredLarkAppId ?? '' }
                  )
                : t(
                    'bots.lark.preferred.noneYet',
                    'No preferred app yet: choose one so scheduled results and orca feishu post know which app sends them.'
                  )}
          </p>
        )}
        {isPreferred ? null : (
          <Button
            size="xs"
            variant="outline"
            disabled={saving}
            onClick={() => void makePreferred()}
          >
            {t('bots.lark.preferred.makePreferred', 'Make preferred')}
          </Button>
        )}
      </div>
    </BotConnectorSection>
  )
}
