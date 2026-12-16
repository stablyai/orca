// @protected-copy: drawn inside the security-surface setup dialog
import React, { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { WeComIcon } from '@/components/icons/WeComIcon'
import { Button } from '@/components/ui/button'
import { DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { botWeComCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotWeCom } from '@/lib/bot-wecom-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import type { Bot } from '../../../../../shared/bot-types'
import { WECOM_ADMIN_CONSOLE_URL } from '../../../../../shared/connector-bot-wecom-contract'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { runWeComCardAction } from './bot-wecom-card-face'

const WECOM = { id: 'wecom', Icon: WeComIcon } as const

/** Add a WeCom AI bot: turn on its long connection in the console, then paste its BotID + Secret. */
export function BotWeComSetupDialog({
  bot,
  open,
  onOpenChange
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  useConnectorSetupOpen(open)
  const aside = useSetupStepAside()
  const [fields, setFields] = useState({ wecomBotId: '', secret: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const generation = React.useRef<object | null>(null)
  React.useLayoutEffect(() => {
    generation.current = {}
    return () => {
      generation.current = null
    }
  }, [open, bot.id, bot.hostId])

  const connect = async (): Promise<void> => {
    const started = generation.current
    const saved = await runWeComCardAction({
      setBusy,
      setError,
      failureMessage: t('bots.wecom.card.failed', 'Something went wrong. Try again.'),
      work: () =>
        botWeComCalls(bot.hostId).connect({
          botId: bot.id,
          wecomBotId: fields.wecomBotId.trim(),
          secret: fields.secret.trim()
        })
    })
    if (!saved || started !== generation.current) {
      return
    }
    void refreshBotWeCom(bot.hostId)
    toast.success(t('bots.wecom.card.saved', 'Saved. Connecting to WeCom…'))
    onOpenChange(false)
  }

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={onOpenChange}
      aside={aside}
      connector={WECOM}
      service={t('bots.wecom.serviceName', 'WeCom')}
      botName={bot.name}
      waiting={false}
    >
      <DialogTitle className="sr-only">
        {t('bots.wecom.serviceName', 'WeCom')} · {bot.name}
      </DialogTitle>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void connect()
        }}
      >
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {t(
            'bots.wecom.setup.steps',
            'In the WeCom admin console, open the bot and turn on API mode with the long connection. Copy its BotID and Secret: the Secret here is the long-connection one, not the callback Token.'
          )}{' '}
          <Button
            type="button"
            variant="link"
            size="inlineText"
            onClick={() => openAppHttpLink(WECOM_ADMIN_CONSOLE_URL)}
          >
            {t('bots.wecom.card.openConsole', 'Open the WeCom console')}
            <ExternalLink className="size-3" />
          </Button>
        </p>
        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <Label htmlFor="wecom-setup-bot-id">{t('bots.wecom.card.botId', 'BotID')}</Label>
            <Input
              id="wecom-setup-bot-id"
              value={fields.wecomBotId}
              onChange={(event) =>
                setFields((current) => ({ ...current, wecomBotId: event.target.value }))
              }
              placeholder={t('bots.wecom.setup.botIdPlaceholder', 'The bot’s BotID')}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wecom-setup-secret">{t('bots.wecom.card.secret', 'Secret')}</Label>
            <Input
              id="wecom-setup-secret"
              type="password"
              value={fields.secret}
              onChange={(event) =>
                setFields((current) => ({ ...current, secret: event.target.value }))
              }
              placeholder={t(
                'bots.wecom.card.secretPlaceholder',
                'Paste the long-connection Secret'
              )}
              autoComplete="off"
            />
          </div>
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.wecom.setup.oneConnection',
            'WeCom keeps one long connection per bot, so connect it on one computer at a time. Nothing is sent to WeCom until you click Connect.'
          )}
        </p>
        <div className="flex justify-end">
          <Button
            type="submit"
            disabled={busy || !fields.wecomBotId.trim() || !fields.secret.trim()}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {t('bots.wecom.card.connect', 'Connect')}
          </Button>
        </div>
      </form>
    </ConnectorSetupDialog>
  )
}
