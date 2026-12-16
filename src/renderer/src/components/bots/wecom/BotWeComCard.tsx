// @protected-copy: WeCom BotID + Secret, connection state and pairing code
import { WeComMembers } from './WeComMembers'
import React, { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { WeComIcon } from '@/components/icons/WeComIcon'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { botWeComCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotWeCom, useBotWeCom } from '@/lib/bot-wecom-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { Bot, BotWeComLink } from '../../../../../shared/bot-types'
import { WECOM_ADMIN_CONSOLE_URL } from '../../../../../shared/connector-bot-wecom-contract'
import { BotConnectorRowFrame } from '../BotConnectorRow'
import { BotConnectorNotice } from '../BotConnectorNotice'
import { BotConnectorSection } from '../bot-connector-people'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { runWeComCardAction, weComCardFace } from './bot-wecom-card-face'

/** One WeCom AI bot: its BotID and Secret, its connection, and the code that pairs its owner. */
export function BotWeComCard({
  bot,
  link,
  title,
  defaultOpen
}: {
  bot: Bot
  link: BotWeComLink
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const uid = React.useId()
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotWeCom(bot.hostId)
  const face = weComCardFace(link, view)
  const owner = face.live ? face.live.ownerWecomUserId : link.ownerWecomUserId
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fields, setFields] = useState({ wecomBotId: '', secret: '' })
  const needsCredential =
    face.kind === 'disconnected' ||
    face.kind === 'auth-error' ||
    face.kind === 'credentials-unreadable' ||
    face.kind === 'host-start-failed'

  const run = async (work: () => Promise<{ ok: boolean; error?: string }>): Promise<boolean> => {
    const ok = await runWeComCardAction({
      setBusy,
      setError,
      failureMessage: t('bots.wecom.card.failed', 'Something went wrong. Try again.'),
      work
    })
    void refreshBotWeCom(bot.hostId)
    return ok
  }

  const connect = async (): Promise<void> => {
    const wecomBotId = (fields.wecomBotId.trim() || link.wecomBotId).trim()
    const secret = fields.secret.trim()
    const saved = await run(() =>
      botWeComCalls(bot.hostId).connect({
        botId: bot.id,
        wecomBotId,
        secret,
        // A saved bot may only be replaced by itself: another BotID is a second row.
        ...(wecomBotId === link.wecomBotId ? { replaceWecomBotId: wecomBotId } : {})
      })
    )
    if (saved) {
      setFields({ wecomBotId: '', secret: '' })
      toast.success(t('bots.wecom.card.saved', 'Saved. Connecting to WeCom…'))
    }
  }

  const reconnect = async (): Promise<void> => {
    const done = await run(() =>
      botWeComCalls(bot.hostId).reconnect({ botId: bot.id, wecomBotId: link.wecomBotId })
    )
    if (done) {
      toast.success(t('bots.wecom.card.reconnecting', 'Reconnecting to WeCom…'))
    }
  }

  const disconnect = (): void => {
    void (async () => {
      const confirmed = await confirm({
        title: t('bots.wecom.card.disconnectTitle', 'Disconnect this WeCom bot?'),
        description: t(
          'bots.wecom.card.disconnectBody',
          '{{name}} stops answering in WeCom, and the saved Secret is deleted from this computer.',
          { name: bot.name }
        ),
        confirmLabel: t('bots.wecom.card.disconnect', 'Disconnect'),
        confirmVariant: 'destructive'
      })
      if (!confirmed) {
        return
      }
      const done = await run(() =>
        botWeComCalls(bot.hostId).disconnect({
          botId: bot.id,
          wecomBotId: link.wecomBotId
        })
      )
      if (done) {
        toast.success(t('bots.wecom.card.disconnectedToast', 'Disconnected from WeCom.'))
      }
    })()
  }

  return (
    <BotConnectorRowFrame
      icon={<WeComIcon className="size-4" />}
      name={title ?? t('bots.wecom.serviceName', 'WeCom')}
      description={face.description}
      status={face.status}
      checking={face.kind === 'loading'}
      defaultOpen={defaultOpen}
      actions={{
        update:
          face.kind === 'taken-over' || face.kind === 'disconnected'
            ? {
                label: t('bots.wecom.card.reconnect', 'Reconnect'),
                onClick: () => void reconnect()
              }
            : null,
        remove: { label: t('bots.wecom.card.disconnect', 'Disconnect'), onSelect: disconnect }
      }}
    >
      <div className="space-y-3">
        {face.hint ? <BotConnectorNotice>{face.hint}</BotConnectorNotice> : null}
        {face.pairingCode ? (
          <BotConnectorSection title={t('bots.wecom.card.pairingTitle', 'Pair the owner')}>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'bots.wecom.card.pairingBody',
                'Only the person who sends this code from a WeCom direct message becomes the owner. Until then, nobody’s message reaches the bot.'
              )}
            </p>
            <div className="flex items-center gap-2">
              <code className="rounded-md bg-muted px-2 py-1 font-mono text-sm">
                {t('bots.wecom.card.pairCommand', 'pair {{code}}', {
                  code: face.pairingCode
                })}
              </code>
              <CopyTextButton
                text={t('bots.wecom.card.pairCommand', 'pair {{code}}', {
                  code: face.pairingCode
                })}
                label={t('bots.wecom.card.copyPairCommand', 'Copy pairing command')}
              />
            </div>
          </BotConnectorSection>
        ) : null}
        {face.kind !== 'off' && owner ? (
          <WeComMembers bot={bot} link={{ ...link, ownerWecomUserId: owner }} />
        ) : null}
        {needsCredential ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault()
              void connect()
            }}
          >
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'bots.wecom.card.whereToFind',
                'Turn on API mode with the long connection for the bot in the WeCom admin console, then paste its BotID and Secret here.'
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
                <Label htmlFor={`${uid}-bot-id`}>{t('bots.wecom.card.botId', 'BotID')}</Label>
                <Input
                  id={`${uid}-bot-id`}
                  value={fields.wecomBotId || (link.ownerWecomUserId ? link.wecomBotId : '')}
                  onChange={(event) =>
                    setFields((current) => ({ ...current, wecomBotId: event.target.value }))
                  }
                  placeholder={link.wecomBotId}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${uid}-secret`}>{t('bots.wecom.card.secret', 'Secret')}</Label>
                <Input
                  id={`${uid}-secret`}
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
            <Button type="submit" size="sm" disabled={busy || !fields.secret.trim()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t('bots.wecom.card.connect', 'Connect')}
            </Button>
          </form>
        ) : error ? (
          <p className="text-xs text-destructive">{error}</p>
        ) : null}
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.wecom.card.howItWorks',
            'WeCom allows one long connection per bot: keep this bot connected in one place at a time. Group chats need an @mention of the bot; everyone else is told to ask the owner.'
          )}
        </p>
      </div>
    </BotConnectorRowFrame>
  )
}
