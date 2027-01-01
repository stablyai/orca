import React, { Suspense, useState } from 'react'
import { KeyRound, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botWeComCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotWeCom, useBotWeCom } from '@/lib/bot-wecom-state'
import { WECOM_AIBOT_CONSOLE_URL } from '#shared/connector-bot-wecom-contract'
import type { Bot, BotWeComLink } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { connectorDiagnosticsAction, runCardAction } from '../connectors/connector-card-actions'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import { wecomCardFace } from './bot-wecom-card-face'
import { WeComCardBody, WeComCardLead } from './BotWeComCardSections'
import { useWeComWhoCanAsk } from './use-wecom-who-can-ask'
import { WeComIcon } from './WeComIcon'

const WECOM = { id: 'wecom', Icon: WeComIcon } as const

const BotWeComSetupDialog = lazyWithRetry(() =>
  import('./BotWeComSetupDialog').then((module) => ({ default: module.BotWeComSetupDialog }))
)

function wecomHowToAsk(botName: string | undefined, botWid: string, t: Translate): string {
  return botName?.trim()
    ? t(
        'bots.wecom.card.howToAsk',
        'Open a direct chat with <code>{{name}}</code> in WeCom, or mention <code>@{{name}}</code> in a group that includes it.',
        { name: botName.trim(), ...HOW_TO_ASK_ESCAPED }
      )
    : t(
        'bots.wecom.card.howToAskById',
        'Open a direct chat with the connected WeCom bot (BotID <code>{{id}}</code>) in WeCom, or mention it in a group that includes it.',
        { id: botWid, ...HOW_TO_ASK_ESCAPED }
      )
}

export function BotWeComCard(p: {
  bot: Bot
  link: BotWeComLink
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const { bot, link, title, defaultOpen } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotWeCom(bot.hostId)
  const face = wecomCardFace(link, view)
  const [busy, setBusy] = useState(false)
  const [updatingCredentials, setUpdatingCredentials] = useState(false)
  const teammate = Boolean(bot.shareViewer)
  const isLocal = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const hostLabel = useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const live = face.live
  const ready = face.kind === 'connected'
  const people = useWeComWhoCanAsk(
    bot,
    {
      botWid: face.wecomBotId,
      ownerWeComUserId: live?.ownerWeComUserId ?? link.ownerWeComUserId,
      ownerName: live?.ownerName ?? link.ownerName
    },
    ready
  )
  const pairingCode = !teammate && face.kind === 'unclaimed' ? live?.pairingCode : undefined
  const showRetry =
    !teammate && view.status === 'ready' && live !== null && live.connectionState !== 'connected'
  const howToAsk = wecomHowToAsk(link.botName, face.wecomBotId, t)

  const retry = (): void => {
    void runCardAction(setBusy, async () => {
      const res = await botWeComCalls(bot.hostId).retry({ botWid: face.wecomBotId })
      if (!res.ok) {
        toast.error(t('bots.wecom.card.retryFailed', 'Could not reconnect to WeCom.'))
        return
      }
      void refreshBotWeCom(bot.hostId)
    })
  }

  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: t('bots.wecom.card.removeTitle', 'Remove this WeCom bot from {{name}}?', {
        name: bot.name
      }),
      description: t(
        'bots.wecom.card.removeNote',
        'Disconnects the WeCom Smart Bot from {{host}} and removes its invited members. The bot itself stays in your WeCom admin console.',
        { host: hostLabel }
      ),
      confirmLabel: t('bots.wecom.card.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    void runCardAction(setBusy, async () => {
      const res = await botWeComCalls(bot.hostId).disconnect({
        botId: bot.id,
        botWid: face.wecomBotId
      })
      if (!res.ok) {
        toast.error(t('bots.wecom.card.removeFailed', 'Could not disconnect WeCom. Try again.'))
        return
      }
      void refreshBotHost(bot.hostId)
      void refreshBotWeCom(bot.hostId)
    })
  }

  return (
    <BotConnectorRow
      connector={WECOM}
      name={title ?? face.title}
      description={face.description}
      status={face.status}
      checking={view.status === 'loading'}
      fix={
        showRetry
          ? {
              label: t('bots.wecom.card.retry', 'Retry connection'),
              onClick: retry,
              disabled: busy
            }
          : null
      }
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={defaultOpen}
      lead={
        <WeComCardLead
          pairingCode={pairingCode}
          lastError={live?.lastError}
          showError={
            Boolean(live?.lastError) && face.kind !== 'connected' && face.kind !== 'loading'
          }
        />
      }
      extra={
        !teammate && live
          ? [
              {
                key: 'retry',
                label: t('bots.wecom.card.retry', 'Retry connection'),
                icon: <RefreshCw />,
                disabled: busy,
                onClick: retry
              },
              {
                key: 'update-credentials',
                label: t('bots.wecom.card.updateCredentials', 'Update credentials'),
                icon: <KeyRound />,
                onClick: () => setUpdatingCredentials(true)
              }
            ]
          : null
      }
      link={{
        label: t('bots.wecom.card.openAdmin', 'Open WeCom admin console'),
        onClick: () => openAppHttpLink(WECOM_AIBOT_CONSOLE_URL)
      }}
      update={
        live
          ? connectorDiagnosticsAction(t, setBusy, () =>
              botWeComCalls(bot.hostId).exportDiagnostics({ botWid: face.wecomBotId })
            )
          : undefined
      }
      remove={
        !teammate
          ? {
              label: t('bots.wecom.card.removeAction', 'Remove {{name}}…', { name: face.title }),
              onSelect: () => void remove(),
              disabled: busy
            }
          : undefined
      }
      body={
        <WeComCardBody
          bot={bot}
          face={face}
          teammate={teammate}
          ready={ready}
          isLocal={isLocal}
          hostLabel={hostLabel}
          howToAsk={howToAsk}
          people={people}
          busy={busy}
          onBusyChange={setBusy}
        />
      }
    >
      {updatingCredentials && live ? (
        <Suspense fallback={null}>
          <BotWeComSetupDialog
            bot={bot}
            replaceBotWid={face.wecomBotId}
            initialBotWid={face.wecomBotId}
            open
            onOpenChange={setUpdatingCredentials}
          />
        </Suspense>
      ) : null}
    </BotConnectorRow>
  )
}
