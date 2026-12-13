import React, { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TelegramIcon } from '@/components/icons/TelegramIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram, useBotTelegram } from '@/lib/bot-telegram-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { botMemberSource, type Bot, type BotTelegramLink } from '../../../../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { AttentionDot } from '../AttentionDot'
import { copyConnectorDiagnostics } from '../bot-connector-diagnostics-copy'
import { BotConnectorRow } from '../BotConnectorRow'
import { BotConnectorSection } from '../bot-connector-people'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { botErrorMessage } from '../bot-presentation'
import { BotWhoCanAskInsetList } from '../BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import { useBotComputerLabel } from '../use-bot-host-label'
import { telegramCardFace } from './bot-telegram-card-face'
import { telegramBotOpenUrl } from './telegram-setup-step'
import { openTelegramClaim, openTelegramSetup } from './TelegramSetupMount'

const TELEGRAM = { id: 'telegram', Icon: TelegramIcon } as const

async function runCardAction(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await work()
  } catch (error: unknown) {
    toast.error(botErrorMessage(error))
  } finally {
    setBusy(false)
  }
}

function TelegramNoticeStrip({
  actionLabel,
  disabled,
  onAction,
  children
}: {
  actionLabel: string
  disabled?: boolean
  onAction: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mb-3 flex items-start gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
      <span className="mt-1.5 flex shrink-0">
        <AttentionDot />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
      <Button size="xs" variant="outline" disabled={disabled} onClick={onAction}>
        {actionLabel}
      </Button>
    </div>
  )
}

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

  const exportDiagnostics = (): void => {
    void runCardAction(setBusy, async () => {
      await copyConnectorDiagnostics(
        () => botTelegramCalls(bot.hostId).exportDiagnostics({ telegramBotId: link.telegramBotId }),
        {
          exportFailed: t('bots.telegram.card.diagnosticsFailed', 'Could not export diagnostics.'),
          copied: t('bots.telegram.card.diagnosticsCopied', 'Diagnostics copied to clipboard'),
          copyFailed: t(
            'bots.telegram.card.diagnosticsCopyFailed',
            'Could not copy diagnostics to clipboard'
          )
        }
      )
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
      <TelegramNoticeStrip
        actionLabel={t('bots.telegram.card.setUpAgain', 'Set up again')}
        disabled={busy}
        onAction={reconnectBot}
      >
        {t(
          'bots.telegram.card.credentialsUnreadableDetail',
          'Couldn’t read the saved Telegram credentials on {{host}}. Set it up again to replace them.',
          { host: hostLabel }
        )}
      </TelegramNoticeStrip>
    ) : face.kind === 'host-start-failed' ? (
      <TelegramNoticeStrip
        actionLabel={t('bots.telegram.card.retry', 'Retry')}
        disabled={busy}
        onAction={() => void refreshBotTelegram(bot.hostId)}
      >
        {t(
          'bots.telegram.card.hostStartFailedDetail',
          'Couldn’t start Telegram on {{host}}. Try again, or set it up again if this keeps happening.',
          { host: hostLabel }
        )}
      </TelegramNoticeStrip>
    ) : face.kind === 'privacy-on' ? (
      <TelegramNoticeStrip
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
      </TelegramNoticeStrip>
    ) : face.kind === 'conflict' ? (
      <TelegramNoticeStrip
        actionLabel={t('bots.telegram.card.retry', 'Retry')}
        disabled={busy}
        onAction={retryPolling}
      >
        {t(
          'bots.telegram.card.conflictDetail',
          'Another app or computer is polling {{handle}}. Stop the other connection, then retry.',
          { handle: face.handle }
        )}
      </TelegramNoticeStrip>
    ) : face.kind === 'unclaimed' ? (
      <TelegramNoticeStrip
        actionLabel={t('bots.telegram.card.finishSetup', 'Finish setup')}
        disabled={busy}
        onAction={finishSetup}
      >
        {t('bots.telegram.card.waitingForPairCode', 'Waiting for the pair code')}
      </TelegramNoticeStrip>
    ) : face.kind === 'auth-error' ? (
      <TelegramNoticeStrip
        actionLabel={t('bots.telegram.card.reconnect', 'Reconnect')}
        disabled={busy}
        onAction={reconnectBot}
      >
        {t(
          'bots.telegram.card.tokenRejectedDetail',
          'Telegram rejected the token for {{handle}}. Reconnect to continue.',
          { handle: face.handle }
        )}
      </TelegramNoticeStrip>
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
      update={{
        label: t('bots.telegram.card.exportDiagnostics', 'Export diagnostics'),
        onClick: exportDiagnostics
      }}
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
        </>
      }
    />
  )
}
