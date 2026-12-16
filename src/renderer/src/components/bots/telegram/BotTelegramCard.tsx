import React, { useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TelegramIcon } from '@/components/icons/TelegramIcon'
import { BotConnectorNotice } from '../BotConnectorNotice'
import { useTranslate } from '@/i18n/use-translate'
import { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram, useBotTelegram } from '@/lib/bot-telegram-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { botMemberSource, type Bot, type BotTelegramLink } from '../../../../../shared/bot-types'
import type { ConnectorTelegramSetSettingsInput } from '../../../../../shared/connector-bot-telegram-contract'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotConnectorRow } from '../BotConnectorRow'
import { BotConnectorSection } from '../bot-connector-people'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { connectorDiagnosticsAction, runCardAction } from '../connector-card-actions'
import { BotWhoCanAskInsetList } from '../BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import { useBotComputerLabel } from '../use-bot-host-label'
import { telegramCardFace } from './bot-telegram-card-face'
import { telegramBotOpenUrl } from './telegram-setup-step'
import { TelegramPrivateChatSection } from './TelegramPrivateChatSection'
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
  const [savingSetting, setSavingSetting] = useState<'topics' | 'sidebar' | null>(null)
  const isLocal = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const hostLabel =
    useBotComputerLabel(bot.hostId) ?? t('bots.telegram.card.thisComputer', 'this computer')

  const people = useMemo((): BotWhoCanAskService => {
    const ownerId = face.live?.ownerTelegramUserId ?? link.ownerTelegramUserId ?? null
    const ownerUsername = face.live?.ownerUsername ?? link.ownerUsername
    const ownerName = ownerUsername
      ? `@${ownerUsername.replace(/^@+/, '')}`
      : (face.live?.ownerName ?? link.ownerName ?? null)
    return {
      listed: (members) =>
        members.filter(
          (m) => botMemberSource(m) === 'telegram' && m.workspaceId === link.telegramBotId
        ),
      stamp: { source: 'telegram', workspaceId: link.telegramBotId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botTelegramCalls(bot.hostId).people({
          telegramBotId: link.telegramBotId,
          query
        })
        if (!res.ok) {
          return res
        }
        return {
          ok: true,
          value: {
            members: res.value.people.map((p) => ({
              id: p.userId,
              name: p.name,
              identity: p.username ? `@${p.username.replace(/^@+/, '')}` : undefined
            })),
            complete: true
          }
        }
      },
      errorMessage: () =>
        t('bots.telegram.whoCanAsk.loadFailed', 'Could not load people from Telegram. Try again.'),
      searchPlaceholder: t('bots.telegram.whoCanAsk.search', 'Search people in Telegram'),
      peopleHeading: t('bots.telegram.whoCanAsk.heading', 'People in Telegram'),
      addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) => ({
        title: t('bots.telegram.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
        detail: t(
          'bots.telegram.whoCanAsk.noMatchDetail',
          'People {{name}} has seen in Telegram appear here. Ask them to send a message in a shared group or DM first.',
          { name: bot.name }
        )
      }),
      ownerId,
      ownerName,
      kind: 'telegram',
      connector: t('bots.telegram.serviceName', 'Telegram'),
      workspace: face.handle,
      outsiders: t(
        'bots.telegram.whoCanAsk.outsiders',
        'Anyone else gets a polite reply to ask you.'
      ),
      notYet: t('bots.telegram.whoCanAsk.notYet', 'Reconnect Telegram to add people.'),
      accessRequests: null
    }
  }, [
    bot.hostId,
    bot.name,
    face.handle,
    face.live,
    link.ownerName,
    link.ownerTelegramUserId,
    link.ownerUsername,
    link.telegramBotId,
    t
  ])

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

  const updateTopicSettings = (
    patch: Omit<ConnectorTelegramSetSettingsInput, 'telegramBotId'>,
    which: 'topics' | 'sidebar'
  ): void => {
    if (busy || savingSetting !== null) {
      return
    }
    setSavingSetting(which)
    void botTelegramCalls(bot.hostId)
      .setSettings({ telegramBotId: link.telegramBotId, ...patch })
      .then(
        (res) => {
          if (!res.ok || res.value.status !== 'ok') {
            toast.error(
              t(
                'bots.telegram.card.updateSettingsFailed',
                'Could not update Telegram bot settings. You can change them in @BotFather instead.'
              )
            )
            return
          }
          void refreshBotTelegram(bot.hostId)
        },
        () => {
          toast.error(
            t(
              'bots.telegram.card.updateSettingsFailed',
              'Could not update Telegram bot settings. You can change them in @BotFather instead.'
            )
          )
        }
      )
      .finally(() => {
        setSavingSetting(null)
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

  const howToAsk = t(
    'bots.telegram.card.howToAsk',
    'Direct message <code>{{handle}}</code>, or mention it in a group or forum topic. Reply to its messages to continue.',
    { handle: face.handle, ...HOW_TO_ASK_ESCAPED }
  )

  const lead =
    face.kind === 'credentials-unreadable' ? (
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
        actionLabel={t('bots.telegram.card.finishSetup', 'Finish setup')}
        disabled={busy}
        onAction={finishSetup}
      >
        {t('bots.telegram.card.waitingForPairCode', 'Waiting for the pair code')}
      </BotConnectorNotice>
    ) : face.kind === 'auth-error' ? (
      <BotConnectorNotice
        actionLabel={t('bots.telegram.card.reconnect', 'Reconnect')}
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

  const hasTopicsEnabled = Boolean(face.live?.hasTopicsEnabled)
  const hasTopicSidebar = Boolean(face.live?.hasTopicSidebar)
  const canEditSettings =
    face.live !== null &&
    (face.kind === 'connected' ||
      face.kind === 'privacy-on' ||
      face.kind === 'reconnecting' ||
      face.kind === 'conflict')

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
      extra={
        face.live && face.kind !== 'unclaimed'
          ? [
              {
                key: 'refresh-settings',
                label: t('bots.telegram.card.refreshSettings', 'Refresh settings'),
                icon: <RefreshCw />,
                disabled: busy || savingSetting !== null,
                onClick: checkPrivacy
              }
            ]
          : null
      }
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
            </div>
          </BotConnectorSection>
          {/* Nobody can ask yet, not even the owner: there is no owner until the code is sent. */}
          {face.kind === 'unclaimed' ? null : <BotWhoCanAskInsetList bot={bot} service={people} />}
          {face.live && face.kind !== 'unclaimed' ? (
            <TelegramPrivateChatSection
              handle={face.handle}
              hasTopicsEnabled={hasTopicsEnabled}
              hasTopicSidebar={hasTopicSidebar}
              canEditSettings={canEditSettings}
              busy={busy}
              savingSetting={savingSetting}
              onUpdate={updateTopicSettings}
            />
          ) : null}
        </>
      }
    />
  )
}
