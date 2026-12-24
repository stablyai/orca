import { useState } from 'react'
import { DingTalkIcon } from '@/components/icons/DingTalkIcon'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botDingTalkCalls, refreshBotDingTalk, useBotDingTalk } from '@/lib/bot-dingtalk-state'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_MAX_MEMBERS } from '../../../../../shared/bot-types'
import type { DingTalkConnectorState } from '../../../../../shared/connector-bot-dingtalk-contract'
import type { LocalConnectorHostFailureReason } from '../../../../../shared/connectors/local-connector-host-contract'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { copyConnectorDiagnostics } from '../connectors/bot-connector-diagnostics-copy'
import {
  localConnectorStartupError,
  localConnectorStartupStatus
} from '../connectors/bot-connector-status'
import { BotDingTalkSetupDialog } from './BotDingTalkSetupDialog'
import { DingTalkPairCode } from './BotDingTalkSetupSteps'

const CONNECTOR = { id: 'dingtalk', Icon: DingTalkIcon } as const

export function BotDingTalkCard({ bot }: { bot: Bot }) {
  const view = useBotDingTalk(bot.hostId)
  return (
    <DingTalkCardView
      bot={bot}
      startupError={localConnectorStartupError(view)}
      ready={view.status === 'ready'}
      app={view.status === 'ready' ? view.apps.find((app) => app.botId === bot.id) : undefined}
    />
  )
}

export function DingTalkCardView(p: {
  bot: Bot
  app?: DingTalkConnectorState
  startupError?: LocalConnectorHostFailureReason
  ready?: boolean
  defaultOpen?: boolean
}) {
  const { bot, app } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [reconnect, setReconnect] = useState(false)
  const clientId = bot.dingtalkApp?.clientId
  const name = t('bots.dingtalk.name', 'DingTalk')
  const howToAsk = t(
    'bots.dingtalk.howToAsk',
    'Send a direct message or @mention the robot in a group.'
  )
  const startup = p.startupError && localConnectorStartupStatus(p.startupError)
  const needsCredentials = app?.connection === 'auth_error' || (p.ready && !app)
  const status =
    startup?.status ??
    (needsCredentials
      ? {
          label: t('bots.dingtalk.authError', 'Credentials need updating'),
          tone: 'attention' as const
        }
      : app?.deliveryRejected
        ? { label: t('bots.dingtalk.rejected', 'Message rejected'), tone: 'attention' as const }
        : app?.connection === 'connected' && app.ownerStaffId
          ? null
          : {
              label: app?.pairingCode
                ? t('bots.dingtalk.pairOwner', 'Pair owner')
                : t('bots.dingtalk.connectionPending', 'Waiting for connection'),
              tone: 'neutral' as const
            })
  const setupError = t('bots.dingtalk.setupError', 'Could not connect to DingTalk.')
  const noMatch = () => ({
    title: t('bots.dingtalk.staffId', 'DingTalk Staff ID'),
    detail: t('bots.dingtalk.staffIdHint', 'Enter a Staff ID from the robot’s organization.')
  })
  const people: BotWhoCanAskService = {
    listed: (members) =>
      members.filter((member) => member.source === 'dingtalk' && member.workspaceId === clientId),
    stamp: { source: 'dingtalk', workspaceId: clientId },
    max: BOT_MAX_MEMBERS,
    search: async (query) => {
      const id = query.trim()
      return {
        ok: true,
        value: { members: /^\S{1,128}$/.test(id) ? [{ id, name: id }] : [], complete: true }
      }
    },
    searchPlaceholder: t('bots.dingtalk.staffId', 'DingTalk Staff ID'),
    peopleHeading: t('bots.dingtalk.staffId', 'DingTalk Staff ID'),
    noMatch,
    idleHint: noMatch(),
    errorMessage: () => setupError,
    ownerId: app?.ownerStaffId ?? null,
    ownerName: app?.ownerStaffId ?? null,
    kind: 'dingtalk',
    connector: name,
    workspace: null,
    outsiders: app?.ownerStaffId ? t('bots.dingtalk.ownerOnly', 'Added people can ask.') : null,
    notYet: t('bots.dingtalk.pairOwner', 'Pair owner')
  }
  const calls = botDingTalkCalls(bot.hostId)
  const remove = async () => {
    if (
      await confirm({
        title: t('bots.dingtalk.removeTitle', 'Disconnect DingTalk?'),
        description: t(
          'bots.dingtalk.removeDescription',
          'Orca removes this computer’s saved credentials and stops receiving messages. Your DingTalk application stays in the developer console.'
        ),
        confirmLabel: t('bots.dingtalk.disconnect', 'Disconnect'),
        confirmVariant: 'destructive'
      })
    ) {
      if ((await calls.disconnect(bot.id)).ok) {
        void refreshBotHost(bot.hostId)
        void refreshBotDingTalk(bot.hostId)
      } else {
        toast.error(setupError)
      }
    }
  }
  const exportDiagnostics = () => {
    const failure = t('bots.dingtalk.diagnosticsFailed', 'Could not copy DingTalk diagnostics.')
    return copyConnectorDiagnostics(calls.diagnostics, {
      exportFailed: failure,
      copyFailed: failure,
      copied: t('bots.dingtalk.diagnosticsCopied', 'Diagnostics copied to clipboard')
    })
  }
  return (
    <BotConnectorRow
      bot={bot}
      connector={CONNECTOR}
      name={name}
      description={app?.robotName ?? clientId}
      status={status}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={p.defaultOpen}
      fix={
        needsCredentials || startup?.kind === 'credentials-unreadable'
          ? {
              label: t('bots.dingtalk.reconnect', 'Update credentials'),
              onClick: () => setReconnect(true)
            }
          : undefined
      }
      update={{
        label: t('bots.dingtalk.diagnostics', 'Export diagnostics'),
        onClick: () => void exportDiagnostics()
      }}
      remove={{ label: t('bots.dingtalk.disconnect', 'Disconnect'), onSelect: () => void remove() }}
      body={
        <div className="space-y-3 pt-2">
          {startup?.kind === 'credentials-unreadable' && (
            <p className="text-xs text-destructive" role="alert">
              {t(
                'bots.dingtalk.repairHint',
                'Unlock the keychain first. Replacing unreadable credentials requires reconnecting all DingTalk robots on this host.'
              )}
            </p>
          )}
          {app?.deliveryRejected && (
            <p className="text-xs text-destructive" role="alert">
              {t(
                'bots.dingtalk.publishHint',
                'DingTalk rejected the last Markdown message. Check publication, visibility and robot permissions.'
              )}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{howToAsk}</p>
          {!app?.ownerStaffId && app?.pairingCode ? (
            <DingTalkPairCode code={app.pairingCode} />
          ) : null}
          <BotWhoCanAskInsetList bot={bot} service={people} />
        </div>
      }
    >
      {reconnect ? <BotDingTalkSetupDialog bot={bot} open onOpenChange={setReconnect} /> : null}
    </BotConnectorRow>
  )
}
