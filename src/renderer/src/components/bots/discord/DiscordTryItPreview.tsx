// @protected-copy: drawn inside the security-surface setup dialog
// Discord's Done screen: a single-message Discord preview with the exact mention form needed.
import React, { useId } from 'react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import {
  useBotSettingsAccounts,
  useBotSettingsComputers
} from '@/components/settings/bots/bot-settings-computers'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import type { BotDiscordView } from '@/lib/bot-discord-state'
import type { Bot, BotDiscordServer } from '../../../../../shared/bot-types'
import {
  discordGuildDefaultBot,
  type ConnectorDiscordUser
} from '../../../../../shared/connector-bot-discord-contract'
import { discordMention } from './bot-discord-copy'
import { discordNeedsHandle } from './discord-setup-step'
import { brandName } from '../../../../../shared/quibo/branding'

const DISCORD_MENTION_PREFIX = brandName('@Orca')

export function DiscordTryItPreview({
  bot,
  asker,
  needsHandle
}: {
  bot: Pick<Bot, 'name' | 'folder'>
  /** Whoever asks in the sample: the linked Discord display name, else "You". */
  asker: string | undefined
  /** True when another agent answers in this server, so picking this one requires its handle. */
  needsHandle: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const headingId = useId()
  const trimmedAsker = asker?.trim()
  const displayName = trimmedAsker || t('bots.discord.setup.preview.you', 'You')
  const initial = Array.from(displayName)[0]?.toLocaleUpperCase() ?? 'Y'
  const now = t('bots.discord.setup.preview.now', 'now')
  const ask = t('bots.discord.setup.preview.ask', 'summarize today’s deploy')
  const command = needsHandle ? discordMention(bot) : DISCORD_MENTION_PREFIX
  const example = `${command} ${ask}`

  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 id={headingId} className="text-xs font-medium">
        {t('bots.discord.setup.tryIt', 'Try it in any channel Orca can see')}
      </h3>
      {/* A sample, not a real conversation: screen readers get what to type instead. */}
      <p className="sr-only">
        {t(
          'bots.discord.setup.preview.label',
          'Mention {{command}} in a Discord channel to ask {{name}}. For example, “{{example}}”.',
          { command, name: bot.name, example }
        )}
      </p>
      <div className="rounded-lg border border-border bg-background py-3 pr-2.5 pl-3">
        <div className="flex items-start gap-2.5">
          <span
            aria-hidden
            className="mt-px flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[11.5px] font-semibold text-muted-foreground"
          >
            {initial}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
            <div aria-hidden className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate text-[13px] leading-[1.3] font-semibold text-foreground">
                {displayName}
              </span>
              <span className="shrink-0 text-[11px] leading-[1.3] text-muted-foreground">
                {now}
              </span>
            </div>
            <div className="flex min-h-6 items-center gap-2">
              <div aria-hidden className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                <span className="inline-flex shrink-0 items-center rounded-[4px] bg-discord-mention px-[5px] py-px font-sans text-[12.5px] leading-[1.35] font-medium whitespace-nowrap text-discord-mention-foreground">
                  {DISCORD_MENTION_PREFIX}
                </span>
                {needsHandle ? (
                  <span
                    className="max-w-full shrink-0 truncate font-mono text-xs leading-[1.4] font-medium whitespace-nowrap text-foreground"
                    title={bot.folder}
                  >
                    {bot.folder}
                  </span>
                ) : null}
                <span className="min-w-0 truncate font-sans text-[13px] leading-[1.4] text-muted-foreground">
                  {ask}
                </span>
              </div>
              <CopyTextButton
                text={example}
                label={t('bots.setup.copyHowToAsk', 'Copy {{text}}', { text: example })}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

export function DiscordSetupDoneView({
  bot,
  server,
  account,
  view,
  asker,
  onClose
}: {
  bot: Bot
  server: BotDiscordServer
  account: ConnectorDiscordUser | null
  view: BotDiscordView
  asker: string | undefined
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const settingsAccount = useBotSettingsAccounts(useBotSettingsComputers()).find((entry) =>
    entry.hostIds.includes(bot.hostId)
  )
  const hostSet = new Set(settingsAccount ? settingsAccount.hostIds : [bot.hostId])
  const accountBots = useBots().filter((entry) => hostSet.has(entry.hostId))
  const liveGuild =
    view.status === 'ready'
      ? view.discord.guilds.find((entry) => entry.guildId === server.guildId)
      : undefined
  const needsHandle = discordNeedsHandle(
    bot,
    accountBots,
    server.guildId,
    liveGuild ? discordGuildDefaultBot(liveGuild, account?.userId) : null
  )
  return (
    <div className="space-y-4">
      <DiscordTryItPreview bot={bot} asker={asker} needsHandle={needsHandle} />
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          'bots.discord.setup.doneNote',
          'Only you can ask {{name}} right now. Add people or Discord roles anytime in Connectors.',
          { name: bot.name }
        )}
      </p>
      <DialogFooter>
        <Button autoFocus onClick={onClose}>
          {t('bots.discord.setup.finish', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}
