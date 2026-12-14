// Personal Weixin row: one account per bot, owner-only direct messages, reply-only by design.
import React, { useMemo, useState } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { WeixinIcon } from '@/components/icons/WeixinIcon'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { botWeixinCalls } from '@/lib/bot-weixin-calls'
import { refreshBotWeixin, useBotWeixin, type BotWeixinView } from '@/lib/bot-weixin-state'
import { toast } from 'sonner'
import type { Bot, BotWeixinAccount } from '../../../../../shared/bot-types'
import {
  WEIXIN_REPLY_CONTEXT_MISSING,
  WEIXIN_REPLY_CONTEXT_STALE,
  type ConnectorWeixinAccountStatus
} from '../../../../../shared/connector-bot-weixin-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotConnectorRowFrame } from '../BotConnectorRow'
import type { BotConnectorStatus } from '../bot-connector-row-parts'
import { BotConnectorNotice } from '../BotConnectorNotice'
import { BotConnectorSection } from '../bot-connector-people'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { copyConnectorDiagnostics } from '../bot-connector-diagnostics-copy'
import { useBotComputerLabel } from '../use-bot-host-label'
import { WhoCanAskInset } from '../BotWhoCanAskInsetList'
import { BotHowToAsk } from '../BotHowToAsk'
import { BotWeixinSetupDialog } from './BotWeixinSetupDialog'

const WEIXIN = { id: 'weixin', Icon: WeixinIcon } as const

/** Runs one card action with its busy flag, outside the component so React Compiler keeps it. */
async function withBusy(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

function liveFor(view: BotWeixinView, ilinkBotId: string): ConnectorWeixinAccountStatus | null {
  return view.status === 'ready'
    ? (view.weixin.accounts.find((entry) => entry.ilinkBotId === ilinkBotId) ?? null)
    : null
}

type CardFace = {
  status: BotConnectorStatus | null
  problem: string | null
  /** Set while Weixin itself paused the account: Retry would not help and is not offered. */
  pausedUntil?: number
}

function resumeTime(intlLocale: string, until: number): string {
  return new Intl.DateTimeFormat(intlLocale, { hour: 'numeric', minute: '2-digit' }).format(
    new Date(until)
  )
}

function statusOf(
  t: Translate,
  live: ConnectorWeixinAccountStatus | null,
  ownerUserId: string | undefined
): CardFace {
  if (!live) {
    return { status: null, problem: null }
  }
  if (live.pollState === 'auth_error') {
    return {
      status: { label: t('bots.weixin.card.signedOut', 'Signed out'), tone: 'attention' },
      problem: t(
        'bots.weixin.card.signedOutDetail',
        'WeChat rejected this account sign-in. Scan again to reconnect.'
      )
    }
  }
  if (live.pollState === 'failed') {
    return {
      status: { label: t('bots.connector.failedToStart', 'Failed to start'), tone: 'attention' },
      problem: t('bots.weixin.card.failedDetail', 'Could not listen to WeChat on this computer.')
    }
  }
  if (live.pollState === 'session_paused') {
    return {
      status: { label: t('bots.weixin.card.paused', 'Paused by WeChat'), tone: 'warning' },
      problem: t(
        'bots.weixin.card.pausedDetail',
        'WeChat paused this account. It resumes on its own; retrying does not skip the wait.'
      ),
      ...(live.sessionPausedUntil ? { pausedUntil: live.sessionPausedUntil } : {})
    }
  }
  if (live.pollState === 'reconnecting' || live.pollState === 'connecting') {
    return {
      status: { label: t('bots.connector.reconnecting', 'Reconnecting…'), tone: 'neutral' },
      problem: null
    }
  }
  if (!ownerUserId) {
    return {
      status: { label: t('bots.weixin.card.needsOwner', 'Confirm the owner'), tone: 'attention' },
      problem: null
    }
  }
  if (live.lastError === WEIXIN_REPLY_CONTEXT_MISSING) {
    return {
      status: { label: t('bots.weixin.card.replyPaused', 'Reply paused'), tone: 'warning' },
      problem: t(
        'bots.weixin.card.replyContextMissing',
        'The conversation this answer belongs to is gone, so nothing was sent. Message the bot again to reopen it.'
      )
    }
  }
  if (live.lastError === WEIXIN_REPLY_CONTEXT_STALE) {
    return {
      status: { label: t('bots.weixin.card.replyPaused', 'Reply paused'), tone: 'warning' },
      problem: t(
        'bots.weixin.card.replyContextStale',
        'WeChat no longer accepts the reply context for that chat, so nothing was sent. Message the bot again to continue.'
      )
    }
  }
  return { status: null, problem: null }
}

export function BotWeixinCard({
  bot,
  account,
  title,
  defaultOpen
}: {
  bot: Bot
  account: BotWeixinAccount
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotWeixin(bot.hostId)
  const live = liveFor(view, account.ilinkBotId)
  const ownerUserId = live?.ownerUserId ?? account.ownerUserId
  const pendingOwner = live?.pendingOwnerUserId ?? null
  const intlLocale = useIntlLocale()
  const { status, problem, pausedUntil } = statusOf(t, live, ownerUserId)
  const [busy, setBusy] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  const isLocal = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const hostLabel = useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const name = account.botName ?? t('bots.weixin.serviceName', 'WeChat')

  const howToAsk = useMemo(
    () =>
      t(
        'bots.weixin.card.howToAsk',
        'Send {{name}} a direct message from your own WeChat. It replies in that chat only, and never starts one.',
        { name: bot.name }
      ),
    [bot.name, t]
  )

  const run = (work: () => Promise<void>): Promise<void> => withBusy(setBusy, work)

  const confirmOwner = (): void => {
    if (!pendingOwner) {
      return
    }
    void run(async () => {
      const res = await botWeixinCalls(bot.hostId).confirmOwner({
        ilinkBotId: account.ilinkBotId,
        userId: pendingOwner
      })
      if (!res.ok) {
        toast.error(t('bots.weixin.card.confirmOwnerFailed', 'Could not confirm that owner.'))
        return
      }
      toast.success(t('bots.weixin.card.ownerConfirmed', 'Owner confirmed'))
      void refreshBotWeixin(bot.hostId)
    })
  }

  const retry = (): void => {
    void run(async () => {
      const res = await botWeixinCalls(bot.hostId).retry({ ilinkBotId: account.ilinkBotId })
      if (!res.ok) {
        toast.error(
          res.error === 'session_paused'
            ? t(
                'bots.weixin.card.retryPaused',
                'WeChat paused this account. It resumes on its own.'
              )
            : t('bots.weixin.card.retryFailed', 'Could not restart WeChat listening.')
        )
        void refreshBotWeixin(bot.hostId)
        return
      }
      void refreshBotWeixin(bot.hostId)
    })
  }

  const exportDiagnostics = (): Promise<boolean> =>
    copyConnectorDiagnostics(
      () => botWeixinCalls(bot.hostId).exportDiagnostics({ ilinkBotId: account.ilinkBotId }),
      {
        exportFailed: t('bots.weixin.card.diagnosticsFailed', 'Could not export diagnostics.'),
        copied: t('bots.weixin.card.diagnosticsCopied', 'Diagnostics copied to clipboard'),
        copyFailed: t('bots.weixin.card.diagnosticsCopyFailed', 'Could not copy to the clipboard')
      }
    )

  const remove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.weixin.card.removeTitle', 'Disconnect {{name}}?', { name }),
      description: t(
        'bots.weixin.card.removeNote',
        'This stops listening on {{host}} and clears the sign-in from this computer. Your WeChat account and chats are untouched.',
        { host: hostLabel }
      ),
      confirmLabel: t('bots.weixin.card.removeConfirm', 'Disconnect'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    await run(async () => {
      const res = await botWeixinCalls(bot.hostId).disconnect({
        botId: bot.id,
        ilinkBotId: account.ilinkBotId
      })
      if (!res.ok) {
        toast.error(t('bots.weixin.card.removeFailed', 'Could not disconnect WeChat.'))
        return
      }
      void refreshBotWeixin(bot.hostId)
    })
  }

  const lead = pendingOwner ? (
    <BotConnectorNotice
      actionLabel={t('bots.weixin.card.confirmOwner', 'Confirm owner')}
      disabled={busy}
      onAction={confirmOwner}
    >
      {t(
        'bots.weixin.card.confirmOwnerDetail',
        'A message arrived from an account Orca has not authorized. Nothing was answered. Confirm it only if that account is yours: {{userId}}',
        { userId: pendingOwner }
      )}
    </BotConnectorNotice>
  ) : live?.pollState === 'auth_error' ? (
    <BotConnectorNotice
      actionLabel={t('bots.weixin.card.scanAgain', 'Scan again')}
      disabled={busy}
      onAction={() => setSetupOpen(true)}
    >
      {t(
        'bots.weixin.card.signedOutDetail',
        'WeChat rejected this account sign-in. Scan again to reconnect.'
      )}
    </BotConnectorNotice>
  ) : pausedUntil ? (
    <BotConnectorNotice>
      {t('bots.weixin.card.pausedUntil', 'WeChat paused this account until about {{time}}.', {
        time: resumeTime(intlLocale, pausedUntil)
      })}
    </BotConnectorNotice>
  ) : live?.pollState === 'reconnecting' ? (
    <BotConnectorNotice
      actionLabel={t('bots.weixin.card.retry', 'Retry')}
      disabled={busy}
      onAction={retry}
    >
      {t(
        'bots.weixin.card.reconnectingDetail',
        'Lost the connection to WeChat. Retrying on its own.'
      )}
    </BotConnectorNotice>
  ) : problem && ownerUserId ? (
    <BotConnectorNotice>{problem}</BotConnectorNotice>
  ) : null

  return (
    <BotConnectorRowFrame
      icon={null}
      logo={<BotAppBrandLogo app={WEIXIN} />}
      name={title ?? t('bots.weixin.serviceName', 'WeChat')}
      description={
        ownerUserId
          ? t('bots.weixin.card.description', 'Replies to {{handle}} only', { handle: name })
          : t('bots.weixin.card.descriptionUnconfirmed', 'Waiting for you to confirm the owner')
      }
      status={status}
      checking={view.status === 'loading'}
      actions={{
        update: {
          label: t('bots.weixin.card.scanAgain', 'Scan again'),
          onClick: () => setSetupOpen(true)
        },
        stop:
          live?.pollState === 'connected' || pausedUntil
            ? null
            : { label: t('bots.weixin.card.retry', 'Retry'), onClick: retry },
        remove: {
          label: t('bots.weixin.card.removeAction', 'Disconnect…'),
          onSelect: () => void remove()
        }
      }}
      defaultOpen={defaultOpen}
      narrowSpans
    >
      {lead}
      <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
        <div className="mb-3 space-y-1.5 text-xs leading-5 text-muted-foreground">
          <p>
            <BotHowToAsk text={howToAsk} />
          </p>
          <p>
            {isLocal
              ? t('bots.weixin.card.listensLocal', 'Listens while {{host}} is awake.', {
                  host: hostLabel
                })
              : t('bots.weixin.card.listensServer', 'Listens while {{host}} is running.', {
                  host: hostLabel
                })}
          </p>
          <p>
            {t(
              'bots.weixin.card.replyOnly',
              'Replies only: it cannot start a chat, send to a group, or carry files.'
            )}
          </p>
        </div>
      </BotConnectorSection>
      <WhoCanAskInset owner={t('bots.whoCanAsk.you', 'You')} />
      <div className="mt-2 flex items-center gap-2">
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => void exportDiagnostics()}>
          {t('bots.weixin.card.exportDiagnostics', 'Export diagnostics')}
        </Button>
      </div>
      {setupOpen ? <BotWeixinSetupDialog bot={bot} open onOpenChange={setSetupOpen} /> : null}
    </BotConnectorRowFrame>
  )
}
