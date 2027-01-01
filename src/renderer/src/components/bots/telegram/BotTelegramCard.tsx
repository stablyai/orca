import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { TelegramIcon } from '@/components/icons/TelegramIcon'
import { Switch } from '@/components/ui/switch'
import { updateBot } from '@/lib/bot-catalog'
import { BotConnectorNotice } from '../connectors/BotConnectorNotice'
import { useTranslate } from '@/i18n/use-translate'
import { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram, useBotTelegram } from '@/lib/bot-telegram-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { Bot, BotTelegramLink } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { useOwnerConnectsNote } from '../connectors/OwnerConnectsGate'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { connectorDiagnosticsAction, runCardAction } from '../connectors/connector-card-actions'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import { telegramCardFace } from './bot-telegram-card-face'
import { useTelegramWhoCanAsk } from './use-telegram-who-can-ask'
import { telegramBotOpenUrl } from './telegram-setup-step'
import { openTelegramClaim, openTelegramSetup } from './TelegramSetupMount'

const TELEGRAM = { id: 'telegram', Icon: TelegramIcon } as const

export function BotTelegramCard({
  bot,
  link,
  title,
  defaultOpen
}: {
  bot: Bot
  link: BotTelegramLink
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotTelegram(bot.hostId)
  const face = telegramCardFace(link, view)
  const [busy, setBusy] = useState(false)
  const isLocal = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const hostLabel =
    useBotComputerLabel(bot.hostId) ?? t('bots.telegram.card.thisComputer', 'this computer')

  const people = useTelegramWhoCanAsk(bot, link)
  const mentionHint = React.useId()

  const checkPrivacy = (): void => {
    void runCardAction(setBusy, async () => {
      const res = await botTelegramCalls(bot.hostId).checkPrivacy({
        telegramBotId: link.telegramBotId
      })
      if (!res.ok || res.value.status !== 'ok') {
        toast.error(
          t('bots.telegram.card.checkPrivacyFailed', 'Could not check Telegram privacy mode.')
        )
        return
      }
      void refreshBotTelegram(bot.hostId)
    })
  }

  const retryPolling = (): void => {
    void runCardAction(setBusy, async () => {
      const res = await botTelegramCalls(bot.hostId).retry({ telegramBotId: link.telegramBotId })
      if (!res.ok) {
        toast.error(t('bots.telegram.card.retryFailed', 'Could not restart Telegram polling.'))
        return
      }
      void refreshBotTelegram(bot.hostId)
    })
  }

  // This link and its people stay until the new bot pairs; the host then moves them over.
  const reconnectBot = (): void => {
    openTelegramSetup(bot, link.telegramBotId)
  }

  // Back to the pair code screen; the host makes a fresh code if the last one expired.
  const finishSetup = (): void => {
    void runCardAction(setBusy, async () => {
      const res = await botTelegramCalls(bot.hostId).claimState({
        telegramBotId: link.telegramBotId
      })
      if (res.ok && res.value.status === 'pending') {
        openTelegramClaim(bot, { bot: res.value.bot, code: res.value.code })
        return
      }
      void refreshBotTelegram(bot.hostId)
    })
  }

  const remove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.telegram.card.removeTitle', 'Remove {{handle}}?', { handle: face.handle }),
      description: t(
        'bots.telegram.card.removeNote',
        'Removing stops new work from Telegram and clears its token from {{host}}. It does not delete {{handle}} in Telegram.',
        { host: hostLabel, handle: face.handle }
      ),
      confirmLabel: t('bots.telegram.card.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    await runCardAction(setBusy, async () => {
      const res = await botTelegramCalls(bot.hostId).disconnect({
        botId: bot.id,
        telegramBotId: link.telegramBotId
      })
      if (!res.ok) {
        toast.error(t('bots.telegram.card.removeFailed', 'Could not remove Telegram bot.'))
        return
      }
      void refreshBotTelegram(bot.hostId)
    })
  }

  const howToAsk = bot.telegramMentionOnly
    ? t(
        'bots.telegram.card.howToAskMentionOnly',
        'Direct message <code>{{handle}}</code>, or mention it in every group or forum request, including replies. Recent messages still provide context.',
        { handle: face.handle, ...HOW_TO_ASK_ESCAPED }
      )
    : t(
        'bots.telegram.card.howToAsk',
        'Direct message <code>{{handle}}</code>, or mention it in a group or forum topic. Reply to its messages to continue.',
        { handle: face.handle, ...HOW_TO_ASK_ESCAPED }
      )

  const ownerConnects = bot.shareViewer?.ownerConnects
  const ownerNote = useOwnerConnectsNote(bot.shareViewer)
  // Setting up again replaces every agent's saved credentials, so only the owner may.
  const unreadable = face.kind === 'credentials-unreadable'
  const lead =
    unreadable && bot.shareViewer ? (
      <BotConnectorNotice>
        {t(
          'bots.connector.credentialsUnreadableOwner',
          'Couldn’t read the saved credentials on {{host}}. The owner has to set it up again on that computer.',
          { host: hostLabel }
        )}
      </BotConnectorNotice>
    ) : unreadable ? (
      <BotConnectorNotice
        actionLabel={t('bots.telegram.card.setUpAgain', 'Set up again')}
        disabled={busy}
        onAction={reconnectBot}
      >
        {t(
          'bots.telegram.card.credentialsUnreadableDetail',
          'Couldn’t read the saved Telegram credentials on {{host}}. They may have been saved by another copy of Orca. Setting it up again replaces saved Telegram bots for all agents here.',
          { host: hostLabel }
        )}
      </BotConnectorNotice>
    ) : face.kind === 'host-start-failed' ? (
      <BotConnectorNotice>
        {t(
          'bots.telegram.card.hostStartFailedDetail',
          'Couldn’t start Telegram on {{host}}. Check file permissions or restart Orca.',
          { host: hostLabel }
        )}
      </BotConnectorNotice>
    ) : face.kind === 'privacy-on' ? (
      <BotConnectorNotice
        actionLabel={t('bots.telegram.card.check', 'Check')}
        disabled={busy}
        onAction={checkPrivacy}
      >
        <BotHowToAsk
          text={t(
            'bots.telegram.card.privacyStrip',
            'Group privacy is on. For groups, turn it off in <code>@BotFather</code> (<code>/setprivacy</code>) or make {{name}} a group admin.',
            { name: bot.name, ...HOW_TO_ASK_ESCAPED }
          )}
        />
      </BotConnectorNotice>
    ) : face.kind === 'conflict' ? (
      <BotConnectorNotice
        actionLabel={t('bots.telegram.card.retry', 'Retry')}
        disabled={busy}
        onAction={retryPolling}
      >
        {t(
          'bots.telegram.card.conflictDetail',
          'Another app or computer is polling {{handle}}. Stop the other connection, then retry.',
          { handle: face.handle }
        )}
      </BotConnectorNotice>
    ) : face.kind === 'unclaimed' ? (
      <BotConnectorNotice
        actionLabel={
          ownerConnects ? undefined : t('bots.telegram.card.finishSetup', 'Finish setup')
        }
        disabled={busy}
        onAction={finishSetup}
      >
        {t('bots.telegram.card.waitingForPairCode', 'Waiting for the pair code')}
      </BotConnectorNotice>
    ) : face.kind === 'auth-error' && ownerNote ? (
      <BotConnectorNotice>{ownerNote}</BotConnectorNotice>
    ) : face.kind === 'auth-error' ? (
      <BotConnectorNotice
        actionLabel={ownerConnects ? undefined : t('bots.telegram.card.reconnect', 'Reconnect')}
        disabled={busy}
        onAction={reconnectBot}
      >
        {t(
          'bots.telegram.card.tokenRejectedDetail',
          'Telegram rejected the token for {{handle}}. Reconnect to continue.',
          { handle: face.handle }
        )}
      </BotConnectorNotice>
    ) : null

  return (
    <BotConnectorRow
      connector={TELEGRAM}
      name={title ?? t('bots.telegram.serviceName', 'Telegram')}
      description={face.description}
      status={face.status}
      checking={view.status === 'loading'}
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={defaultOpen}
      lead={lead}
      link={{
        label: t('bots.telegram.setup.openTelegram', 'Open in Telegram'),
        onClick: () =>
          openAppHttpLink(telegramBotOpenUrl(link.botUsername), { destination: 'system' })
      }}
      update={connectorDiagnosticsAction(t, setBusy, () =>
        botTelegramCalls(bot.hostId).exportDiagnostics({ telegramBotId: link.telegramBotId })
      )}
      remove={{
        label: t('bots.telegram.card.removeAction', 'Remove {{handle}}…', { handle: face.handle }),
        onSelect: () => void remove()
      }}
      body={
        <>
          <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
            <div className="mb-3 space-y-1.5 text-xs leading-5 text-muted-foreground">
              <p>
                <BotHowToAsk text={howToAsk} />
              </p>
              <p>
                {isLocal
                  ? t('bots.telegram.card.listensLocal', 'Listens while {{host}} is awake.', {
                      host: hostLabel
                    })
                  : t('bots.telegram.card.listensServer', 'Listens while {{host}} is running.', {
                      host: hostLabel
                    })}
              </p>
              {!bot.shareViewer && face.kind !== 'unclaimed' && (
                <div>
                  <label className="flex items-center justify-between gap-3 text-foreground">
                    {t(
                      'bots.telegram.card.mentionOnly',
                      'Require @mentions in all Telegram groups'
                    )}
                    <Switch
                      size="compact"
                      disabled={busy}
                      aria-describedby={mentionHint}
                      checked={bot.telegramMentionOnly ?? false}
                      onCheckedChange={(telegramMentionOnly) =>
                        void runCardAction(setBusy, async () => {
                          await updateBot(bot, { telegramMentionOnly })
                        })
                      }
                    />
                  </label>
                  <p id={mentionHint}>
                    {t(
                      'bots.telegram.card.mentionOnlyTriggers',
                      'When on, Telegram group messages can’t start automations for this agent.'
                    )}
                  </p>
                </div>
              )}
            </div>
          </BotConnectorSection>
          {/* Nobody can ask yet, not even the owner: there is no owner until the code is sent. */}
          {face.kind === 'unclaimed' ? null : <BotWhoCanAskInsetList bot={bot} service={people} />}
        </>
      }
    />
  )
}
