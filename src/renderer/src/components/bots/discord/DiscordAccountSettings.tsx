import React, { useState } from 'react'
import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { SettingsSubsectionHeader } from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroupScrollRows } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotDiscord, useBotDiscord, type BotDiscordView } from '@/lib/bot-discord-state'
import { botDiscordServers } from '../../../../../shared/bot-types'
import {
  BOT_DISCORD_GUILD_IN_USE,
  discordGlobalDefaultBot,
  discordGuildDefaultBot
} from '../../../../../shared/connector-bot-discord-contract'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ConnectorDefaultBotPicker } from '../ConnectorDefaultBotPicker'
import { notifyDiscordKeptOnOtherComputer } from './BotDiscordCard'
import { botDiscordErrorMessage } from './bot-discord-copy'

export const shouldShowDiscordAccountSettings = (view: BotDiscordView, count: number): boolean =>
  view.status === 'failed'
    ? count > 0
    : view.status === 'ready' &&
      (view.discord.allowed || view.discord.accounts.length > 0 || view.discord.guilds.length > 0)

export function DiscordAccountSettings(p: {
  hostId: ExecutionHostId
  botHostIds?: readonly ExecutionHostId[]
  hostName: string | null
}): React.JSX.Element | null {
  const { hostId, botHostIds, hostName } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotDiscord(hostId)
  const hostSet = new Set(botHostIds?.length ? botHostIds : [hostId])
  const discordBots = useBots().filter(
    (b) => hostSet.has(b.hostId) && botDiscordServers(b).length > 0
  )
  const [busyId, setBusyId] = useState<string | null>(null)
  if (!shouldShowDiscordAccountSettings(view, discordBots.length)) {
    return null
  }
  const primary = view.status === 'ready' ? view.discord.accounts[0] : undefined
  const guilds =
    view.status === 'ready' ? view.discord.guilds.filter((g) => g.installed && g.joined) : []
  const saveDefault = async (botId: string | null, guildId?: string): Promise<void> => {
    const res = await botDiscordCalls(hostId).setDefaultBot({
      botId,
      ...(guildId ? { guildId } : {}),
      ...(primary?.userId ? { userId: primary.userId } : {})
    })
    if (!res.ok) {
      toast.error(botDiscordErrorMessage(res.error, hostName))
    }
    await refreshBotDiscord(hostId)
  }
  const disconnect = async (guildId: string, server: string): Promise<void> => {
    const ok = await confirm({
      title: t('bots.discord.account.disconnectTitle', 'Disconnect {{server}}?', { server }),
      description: t(
        'bots.discord.account.disconnectNote',
        'Disconnects {{server}} from your Orca account. Make sure no other computer on your account still uses it. Orca stays in Discord if another Orca account still uses it.',
        { server }
      ),
      confirmLabel: t('bots.discord.account.disconnect', 'Disconnect'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    setBusyId(guildId)
    const res = await botDiscordCalls(hostId).disconnect({ guildId })
    setBusyId(null)
    if (!res.ok && res.error === BOT_DISCORD_GUILD_IN_USE) {
      notifyDiscordKeptOnOtherComputer(server)
    } else if (!res.ok && res.error !== 'not_connected') {
      toast.error(botDiscordErrorMessage(res.error, hostName))
    }
    await refreshBotDiscord(hostId)
  }
  const row = (key: string, title: string, subtitle: string, right: React.ReactNode) => (
    <div key={key} className="flex items-center gap-3 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{title}</p>
        <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
      </div>
      {right}
    </div>
  )
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('bots.discord.account.title', 'Discord')}
        description={
          hostName
            ? t(
                'bots.discord.account.descriptionOnHost',
                'Your personal default when you mention @Orca without naming one on {{host}}.',
                { host: hostName }
              )
            : t(
                'bots.discord.account.description',
                'Your personal default when you mention @Orca without naming one, per server and for direct messages.'
              )
        }
      />
      {view.status === 'failed' ? (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            {botDiscordErrorMessage(view.error, hostName)}
          </p>
          <Button size="sm" variant="outline" onClick={() => void refreshBotDiscord(hostId)}>
            {t('bots.discord.setup.retry', 'Try again')}
          </Button>
        </div>
      ) : view.status === 'ready' && primary ? (
        <div className="divide-y divide-border rounded-md border border-border">
          <SettingsGroupScrollRows
            rowCount={guilds.length + 1}
            label={t('bots.discord.account.title', 'Discord')}
            inset
            rowsClassName="divide-y divide-border"
          >
            {row(
              'global',
              t('bots.discord.account.dmAndFallback', 'Direct messages and fallback'),
              t('bots.discord.account.linkedAs', 'Linked as @{{username}}', {
                username: primary.username
              }),
              <ConnectorDefaultBotPicker
                bots={discordBots}
                defaultBotId={discordGlobalDefaultBot(view.discord, primary.userId)}
                ariaLabel={t(
                  'bots.discord.account.globalDefaultLabel',
                  'Your default for direct messages and fallback'
                )}
                onChoose={(id) => saveDefault(id)}
              />
            )}
            {guilds.map((g) => {
              const list = discordBots.filter((b) =>
                botDiscordServers(b).some((e) => e.guildId === g.guildId)
              )
              const def = discordGuildDefaultBot(g, primary.userId)
              const sub = list.length
                ? t('bots.discord.account.yourDefaultHere', 'Your default in this server')
                : t('bots.discord.account.noBotsInServer', 'No bots in this server')
              return row(
                g.guildId,
                g.name,
                sub,
                <>
                  {(list.length > 0 || def) && (
                    <ConnectorDefaultBotPicker
                      bots={list}
                      defaultBotId={def}
                      ariaLabel={t(
                        'bots.discord.account.serverDefaultLabel',
                        'Your default in {{server}}',
                        { server: g.name }
                      )}
                      onChoose={(id) => saveDefault(id, g.guildId)}
                    />
                  )}
                  {list.length === 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyId === g.guildId}
                      onClick={() => void disconnect(g.guildId, g.name)}
                    >
                      {t('bots.discord.account.disconnect', 'Disconnect')}
                    </Button>
                  )}
                </>
              )
            })}
          </SettingsGroupScrollRows>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {isPairedWebClientWindow()
            ? t(
                'bots.discord.account.linkFromApp',
                'Link Discord from Orca on a computer paired to {{host}}.',
                { host: hostName ?? '' }
              )
            : t(
                'bots.discord.account.unlinked',
                'Add Discord from Connectors or Settings › Accounts › Linked accounts to link your account.'
              )}
        </p>
      )}
    </section>
  )
}
