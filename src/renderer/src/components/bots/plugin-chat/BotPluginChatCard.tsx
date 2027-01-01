import React, { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { botPluginCalls } from '@/lib/bot-connector-host-calls'
import { isAccountOfPluginApp, refreshBotPlugins, useBotPlugins } from '@/lib/bot-plugin-state'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { Bot, BotPluginAccount } from '#shared/bot-types'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import { useOwnerConnectsNote } from '../connectors/OwnerConnectsGate'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { BotConnectorNotice } from '../connectors/BotConnectorNotice'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { runCardAction } from '../connectors/connector-card-actions'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import {
  pluginCardFace,
  pluginLoginsUnreadable,
  pluginNotRunning,
  pluginSays,
  pluginUnreachable
} from './bot-plugin-card-face'
import { PLUGIN_BRAND, pluginSetup } from './plugin-setup-request'
import { PluginConnectorSlot } from './PluginConnectorSlot'
import { usePluginWhoCanAsk } from './use-plugin-who-can-ask'

/** An account of a chat app that a plugin connects. */
export function BotPluginChatCard({
  bot,
  account,
  title
}: {
  bot: Bot
  account: BotPluginAccount
  title: BotConnectorTitle
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const people = usePluginWhoCanAsk(bot, account)
  const view = useBotPlugins(bot.hostId)
  const { kind, status, live } = pluginCardFace(account, bot.id, view)
  const [busy, setBusy] = useState(false)
  const { appName, id, name, pluginKey } = account
  const calls = botPluginCalls(bot.hostId)
  const ref = { botId: bot.id, accountId: id }
  const host =
    useBotComputerLabel(bot.hostId) ?? t('bots.telegram.card.thisComputer', 'this computer')
  const label = name ? `${appName} · ${name}` : appName
  const remove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.pluginChat.removeTitle', 'Remove {{app}}?', { app: label }),
      description: t(
        'bots.pluginChat.removeNote',
        'Its login is deleted, and nobody can ask {{name}} there any more. The plugin stays installed.',
        { name: bot.name }
      ),
      confirmLabel: t('bots.pluginChat.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    await runCardAction(setBusy, async () => {
      const removed = await calls.disconnect(ref)
      if (!removed.ok) {
        toast.error(t('bots.pluginChat.removeFailed', 'Could not remove {{app}}.', { app: label }))
      }
      void refreshBotPlugins(bot.hostId)
    })
  }

  const app =
    view.status === 'ready' ? view.apps.find((entry) => isAccountOfPluginApp(account, entry)) : null
  const finishSetup = (): void =>
    void runCardAction(setBusy, async () => {
      const claim = await calls.claimState(ref)
      if (app && claim.ok && claim.value?.status === 'pending') {
        pluginSetup.open(bot, { app, accountId: id, claim: claim.value })
      } else {
        void refreshBotPlugins(bot.hostId)
      }
    })
  const retry = (): void =>
    void runCardAction(setBusy, async () => {
      await calls.retry(ref)
      void refreshBotPlugins(bot.hostId)
    })
  const tryAgain = { label: t('bots.telegram.card.retry', 'Retry'), onAction: retry }
  const signIn = (label: string) =>
    app ? { label, onAction: () => void pluginSetup.open(bot, { app, accountId: id }) } : undefined
  const reconnect = signIn(t('bots.telegram.card.reconnect', 'Reconnect'))
  const notices: Partial<
    Record<
      typeof kind,
      { text: string; action?: { label: string; onAction: () => void }; said?: boolean }
    >
  > = {
    'plugin-stopped': { text: pluginNotRunning(pluginKey, t) },
    'signed-out': {
      text: t('bots.pluginChat.signedOut', '{{app}} signed {{name}} out. Reconnect to continue.', {
        app: appName,
        name: name ?? bot.name
      }),
      action: reconnect,
      said: true
    },
    'other-bot': {
      text: t('bots.pluginChat.otherAccount', 'That login belongs to another account.'),
      action: reconnect
    },
    lost: {
      text: t('bots.pluginChat.loginLost', 'Its saved login is gone. Reconnect to continue.'),
      action: reconnect
    },
    blocked: {
      text: t('bots.pluginChat.blocked', '{{app}} doesn’t let {{name}} in.', {
        app: appName,
        name: name ?? bot.name
      }),
      action: tryAgain,
      said: true
    },
    waiting: { text: pluginUnreachable(appName, t), action: tryAgain, said: true },
    unclaimed: {
      text: t('bots.telegram.card.waitingForPairCode', 'Waiting for the pair code'),
      action: bot.shareViewer?.ownerConnects
        ? undefined
        : { label: t('bots.telegram.card.finishSetup', 'Finish setup'), onAction: finishSetup }
    },
    'host-start-failed': {
      text: t(
        'bots.lark.connection.hostStartFailedDetail',
        'Couldn’t start {{service}} on {{host}}. Check file permissions or restart Orca.',
        { service: appName, host }
      )
    },
    'credentials-unreadable': {
      text: pluginLoginsUnreadable(bot, host, t),
      action: bot.shareViewer
        ? undefined
        : signIn(t('bots.telegram.card.setUpAgain', 'Set up again'))
    }
  }
  const ownerNote = useOwnerConnectsNote(bot.shareViewer)
  const notice =
    ownerNote && ['signed-out', 'other-bot', 'lost'].includes(kind)
      ? { ...notices[kind], text: ownerNote, action: undefined }
      : notices[kind]
  const howToAsk = t(
    'bots.pluginChat.howToAsk',
    'Direct message <code>{{handle}}</code>, or mention it in a group. Reply to its messages to continue.',
    { handle: name ?? appName, ...HOW_TO_ASK_ESCAPED }
  )
  return (
    <BotConnectorRow
      connector={PLUGIN_BRAND}
      name={title}
      description={t('bots.pluginChat.through', 'Through the plugin {{plugin}}', {
        plugin: pluginKey
      })}
      status={status}
      checking={view.status === 'loading'}
      lead={
        notice ? (
          <BotConnectorNotice
            actionLabel={notice.action?.label}
            disabled={busy}
            onAction={notice.action?.onAction}
          >
            {notice.text}
            {notice.said && live?.text ? <p>{pluginSays(appName, live.text, t)}</p> : null}
          </BotConnectorNotice>
        ) : null
      }
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      remove={{
        label: t('bots.pluginChat.removeAction', 'Remove {{app}}…', { app: label }),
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
                {t('bots.telegram.card.listensLocal', 'Listens while {{host}} is awake.', { host })}
              </p>
            </div>
          </BotConnectorSection>
          {kind === 'unclaimed' ? null : <BotWhoCanAskInsetList bot={bot} service={people} />}
          {app?.connectorPanelId && !bot.shareViewer && kind !== 'unclaimed' ? (
            <PluginConnectorSlot
              key={JSON.stringify([bot.hostId, bot.id, id, pluginKey, app.connectorPanelId])}
              requestHostId={bot.hostId}
              pluginKey={pluginKey}
              contributionId={app.connectorPanelId}
              title={app.name}
            />
          ) : null}
        </>
      }
    />
  )
}
