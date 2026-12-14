// Which of a bot's Feishu/Lark apps its own messages go through: a person's explicit choice, shown
// on every app card so a bot bound to several apps is never left with an implicit sender.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { botLarkApps, type Bot, type BotLarkApp } from '../../../../../shared/bot-types'
import {
  larkAppName,
  larkProactiveAppName,
  preferredLarkApp
} from '../../../../../shared/lark/lark-proactive-app'
import { BotConnectorSection } from '../bot-connector-people'

/** Saves the preference; returns the failure instead of throwing so the component stays bailout-free. */
async function savePreferred(bot: Bot, appId: string): Promise<Error | null> {
  try {
    await updateBot(bot, { preferredLarkAppId: appId })
    return null
  } catch (error: unknown) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

export function BotLarkPreferredApp({
  bot,
  app,
  live
}: {
  bot: Bot
  app: BotLarkApp
  /** The host's own status for this app when it has one: absent means it cannot tell, not "unpaired". */
  live?: { ownerOpenId?: string } | null
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const apps = botLarkApps(bot)
  const preferred = preferredLarkApp(bot)
  const isPreferred = bot.preferredLarkAppId === app.appId
  const preferredGone = Boolean(bot.preferredLarkAppId) && preferred === null
  const otherPreferred = preferred && preferred.appId !== app.appId ? preferred : null
  // One app and no choice made: this app is what sends, so there is nothing to choose or make.
  const noChoiceNeeded = apps.length === 1 && !bot.preferredLarkAppId
  // A host that lists this app without an owner has not paired it; the record alone cannot say.
  const needsPairing = live !== undefined && live !== null && !live.ownerOpenId

  const makePreferred = async (): Promise<void> => {
    setSaving(true)
    const failure = await savePreferred(bot, app.appId)
    setSaving(false)
    if (failure) {
      toast.error(
        t('bots.lark.preferred.saveFailed', 'Could not save the preferred app. Try again.')
      )
      console.warn('[bots] saving the preferred Feishu / Lark app failed', failure)
      return
    }
    toast.success(t('bots.lark.preferred.saved', 'Preferred Feishu / Lark app saved.'))
  }

  return (
    <BotConnectorSection title={t('bots.lark.preferred.title', 'Proactive messages')}>
      <div className="mb-3 space-y-2 text-xs leading-5 text-muted-foreground">
        <p className="text-foreground" data-testid="lark-app-identity">
          {t('bots.lark.preferred.thisApp', 'This app: {{name}}', {
            name: larkAppName(app, bot.name)
          })}
          <span className="text-muted-foreground"> · {app.appId}</span>
        </p>
        {isPreferred ? (
          <p className="text-foreground" data-testid="lark-preferred-badge">
            {needsPairing
              ? t(
                  'bots.lark.preferred.isPreferredUnpaired',
                  'Preferred, but not paired yet: message this app from the owner’s Feishu account and send the pairing code before it can post.'
                )
              : t(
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
                : noChoiceNeeded
                  ? t(
                      'bots.lark.preferred.onlyApp',
                      'Only one Feishu / Lark app is connected, so this app sends scheduled results and orca feishu post.'
                    )
                  : t(
                      'bots.lark.preferred.noneYet',
                      'No preferred app yet: choose one so scheduled results and orca feishu post know which app sends them.'
                    )}
          </p>
        )}
        {isPreferred || noChoiceNeeded ? null : (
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
