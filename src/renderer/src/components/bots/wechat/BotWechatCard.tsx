import React from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { WechatIcon } from '@/components/icons/WechatIcon'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botWechatCalls } from '@/lib/bot-wechat-calls'
import { refreshBotWechat, useBotWechat } from '@/lib/bot-wechat-state'
import { wechatMembersOf, type Bot, type BotWechatLink } from '../../../../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import type { WechatPollState } from '../../../../../shared/connector-bot-wechat-contract'
import { BotConnectorSection } from '../bot-connector-people'
import { BotConnectorNotice } from '../BotConnectorNotice'
import { BotConnectorRow } from '../BotConnectorRow'
import { BotHowToAsk } from '../BotHowToAsk'
import { BotWhoCanAskInsetList } from '../BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import type { BotConnectorStatus } from '../bot-connector-row-parts'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { localConnectorStartupError, localConnectorStartupStatus } from '../bot-connector-status'
import { botErrorMessage } from '../bot-presentation'
import { useBotComputerLabel } from '../use-bot-host-label'
import { openWechatSetup } from './WechatSetupMount'

const WECHAT = { id: 'wechat', Icon: WechatIcon } as const

function statusOf(
  t: ReturnType<typeof useTranslate>,
  pollState: WechatPollState | undefined,
  lastError: string | undefined
): BotConnectorStatus | null {
  switch (pollState) {
    case 'connected':
      return null
    case 'auth_error':
      return {
        label: t('bots.wechat.status.authError', 'Token expired'),
        tone: 'attention'
      }
    case 'failed':
      return {
        label: t('bots.wechat.status.failed', 'Not connected'),
        tone: 'attention'
      }
    case 'connecting':
    case 'reconnecting':
      return {
        label: t('bots.wechat.status.connecting', 'Connecting…'),
        tone: 'warning'
      }
    case 'disconnected':
    case undefined:
      return {
        label: lastError
          ? t('bots.wechat.status.lastError', 'Last error: {{error}}', { error: lastError })
          : t('bots.wechat.status.disconnected', 'Not connected'),
        tone: 'warning'
      }
  }
}

export function BotWechatCard({
  bot,
  link,
  title
}: {
  bot: Bot
  link: BotWechatLink
  title: BotConnectorTitle
}): React.JSX.Element {
  const t = useTranslate()
  const computer = useBotComputerLabel(bot.hostId)
  const view = useBotWechat(bot.hostId)
  const live =
    view.status === 'ready'
      ? view.wechat.bots.find((entry) => entry.wechatBotId === link.wechatBotId)
      : undefined
  const confirm = useConfirmationDialog()
  const startupError = localConnectorStartupError(view)
  const startup = startupError ? localConnectorStartupStatus(startupError) : null
  const unreadable = startup?.kind === 'credentials-unreadable'
  const reconnect = (): void => {
    openWechatSetup(bot, link.wechatBotId)
  }

  const people: BotWhoCanAskService = {
    listed: (members) => wechatMembersOf(members, link.wechatBotId),
    stamp: { source: 'wechat', workspaceId: link.wechatBotId },
    max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
    search: async () => ({
      ok: true,
      value: { members: [], complete: true }
    }),
    errorMessage: () => t('bots.wechat.whoCanAsk.loadFailed', 'WeChat has no people search here.'),
    searchPlaceholder: t('bots.wechat.whoCanAsk.search', 'Search WeChat people'),
    peopleHeading: t('bots.wechat.whoCanAsk.heading', 'WeChat people'),
    addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
    noMatch: () => ({
      title: t('bots.wechat.whoCanAsk.noMatch', 'No match'),
      detail: t('bots.wechat.whoCanAsk.noMatchDetail', 'Nobody to add here yet.')
    }),
    idleHint: {
      title: t('bots.wechat.whoCanAsk.idle', 'Owner only'),
      detail: t(
        'bots.wechat.whoCanAsk.idleDetail',
        'WeChat answers its owner; add members in the bot record when needed.'
      )
    },
    ownerId: live?.ownerUserId ?? link.ownerUserId ?? null,
    ownerName: live?.ownerName ?? link.ownerName ?? null,
    kind: 'wechat',
    connector: 'WeChat',
    workspace: link.ownerName ?? link.ownerUserId ?? null,
    outsiders: t('bots.wechat.whoCanAsk.outsiders', 'Strangers get no answer.'),
    notYet: t('bots.wechat.whoCanAsk.notYet', 'Not connected yet.')
  }

  const disconnect = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.wechat.disconnectTitle', 'Remove this WeChat bot?'),
      description: t(
        'bots.wechat.disconnectBody',
        'It stops answering WeChat right away. You can add it again with its token.'
      ),
      confirmLabel: t('bots.wechat.disconnect', 'Remove')
    })
    if (!confirmed) {
      return
    }
    const result = await botWechatCalls(bot.hostId).disconnect({
      botId: bot.id,
      wechatBotId: link.wechatBotId
    })
    if (!result.ok) {
      toast.error(botErrorMessage(result.error))
      return
    }
    await refreshBotHost(bot.hostId)
    refreshBotWechat(bot.hostId)
  }

  const howToAsk = t('bots.wechat.howToAsk', 'DM the bot on WeChat.')
  return (
    <BotConnectorRow
      connector={WECHAT}
      name={title}
      description={
        live?.ownerName
          ? t('bots.wechat.ownerDescription', 'WeChat DM with {{owner}}.', {
              owner: live.ownerName
            })
          : t('bots.wechat.descriptionDefault', 'WeChat DM through the iLink bot.')
      }
      status={startup ? startup.status : statusOf(t, live?.pollState, live?.lastError)}
      checking={view.status === 'loading'}
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      lead={
        startup ? (
          <BotConnectorNotice
            actionLabel={
              unreadable
                ? t('bots.wechat.card.setUpAgain', 'Set up again')
                : t('bots.wechat.card.retry', 'Retry')
            }
            onAction={reconnect}
          >
            {unreadable
              ? t(
                  'bots.wechat.card.credentialsUnreadableDetail',
                  "Couldn't read the saved WeChat credentials on {{host}}. They may have been saved by another copy of Orca. Setting it up again replaces saved WeChat bots for all agents here.",
                  { host: computer ?? t('bots.host.thisComputer', 'this computer') }
                )
              : t(
                  'bots.wechat.card.hostStartFailedDetail',
                  "Couldn't start WeChat on {{host}}. Check file permissions or restart Orca.",
                  { host: computer ?? t('bots.host.thisComputer', 'this computer') }
                )}
          </BotConnectorNotice>
        ) : null
      }
      remove={{
        label: t('bots.connector.removeFrom', 'Remove from {{place}}…', {
          place: link.ownerName ?? link.ownerUserId
        }),
        onSelect: () => void disconnect()
      }}
      body={
        <>
          <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
            <div className="mb-3 space-y-1.5 text-xs leading-5 text-muted-foreground">
              <p>
                <BotHowToAsk text={howToAsk} />
              </p>
              <p>
                {t('bots.wechat.listensLocal', 'Listens while {{host}} is awake.', {
                  host: computer ?? t('bots.host.thisComputer', 'this computer')
                })}
              </p>
            </div>
          </BotConnectorSection>
          <BotWhoCanAskInsetList bot={bot} service={people} />
        </>
      }
    />
  )
}
