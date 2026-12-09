// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Check, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { DiscordIcon } from '@/components/icons/DiscordIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { DiscordAwait } from '@/lib/bot-discord-state'
import { focusOpenedBrowserLink } from '@/lib/browser/navigation/browser-link-focus'
import { cn } from '@/lib/class-names'
import { connectorBrowserChoices, type ConnectorBrowser } from '@/lib/connector-page-browser-policy'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  ConnectorDiscordGuildListEntry,
  ConnectorDiscordInstallResponse
} from '../../../../../shared/connector-bot-discord-contract'
import { ConnectWaiting } from '../connector-connect-parts'
import { ConnectorPageBrowserPicker } from '../ConnectorPageBrowserPicker'
import { botDiscordErrorMessage } from './bot-discord-copy'
import type { BotDiscordSetupStep } from './discord-setup-step'

export type DiscordInstallUiState = {
  link: ConnectorDiscordInstallResponse | null
  minting: boolean
  error: string | null
  waiting: boolean
  joinable: ConnectorDiscordGuildListEntry[]
  joiningGuildId: string | null
}

export const INITIAL_DISCORD_INSTALL_UI: DiscordInstallUiState = {
  link: null,
  minting: false,
  error: null,
  waiting: false,
  joinable: [],
  joiningGuildId: null
}

const STEP_STYLE = {
  done: ['bg-muted/40 px-3 py-2.5', 'bg-status-success text-white'],
  active: ['gap-2.5 bg-card px-3.5 py-3', 'bg-primary text-primary-foreground'],
  upcoming: ['gap-2 bg-muted/40 px-3.5 py-3 opacity-70', 'border border-border bg-card']
} as const

function StepCard(p: {
  n: 1 | 2
  title: string
  state: keyof typeof STEP_STYLE
  children?: React.ReactNode
}) {
  const [frame, badge] = STEP_STYLE[p.state]
  return (
    <div className={cn('flex flex-col rounded-[10px] border border-border', frame)}>
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className={cn(
            'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
            badge
          )}
        >
          {p.state === 'done' ? <Check className="size-3 stroke-[2.75]" /> : p.n}
        </span>
        <span className="min-w-0 flex-1 text-[13px] font-medium">{p.title}</span>
      </div>
      {p.children}
    </div>
  )
}

function InviteUrlRow({
  authorizeUrl,
  expiresAt,
  onCopy
}: ConnectorDiscordInstallResponse & { onCopy?: () => void }) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(
    new Date(expiresAt)
  )
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <span
          title={authorizeUrl}
          onCopy={onCopy}
          className="flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-muted/60 px-2.5 font-mono text-[11.5px] text-muted-foreground"
        >
          {authorizeUrl}
        </span>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card">
          <CopyTextButton
            text={authorizeUrl}
            label={t('bots.discord.setup.copyInvite', 'Copy invite link')}
            onCopied={onCopy}
          />
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'bots.discord.setup.inviteNoteUntil',
          'Works once, until {{time}}. Orca leaves any unrecognized server automatically.',
          { time }
        )}
      </p>
    </div>
  )
}

export function DiscordTwoStepView({
  bot,
  hostName,
  step,
  ui,
  discordAwait,
  actions
}: {
  bot: Bot
  hostName: string | null
  step: Extract<BotDiscordSetupStep, { kind: 'link' | 'install' }>
  ui: DiscordInstallUiState
  discordAwait: DiscordAwait
  actions: {
    close: () => void
    link: (d: ConnectorBrowser) => void
    join: (entry: ConnectorDiscordGuildListEntry) => void
    beforeInviteOpen: (
      d: ConnectorBrowser,
      opening: Promise<boolean>,
      cancel: () => void
    ) => { beforeWorkspaceReveal: () => void } | void
    inviteOpened: (d: ConnectorBrowser) => void
    copyInvite: () => void
    newLink: () => void
  }
}) {
  const t = useTranslate()
  const linked = step.kind === 'install'
  const canInstall = step.state.canInstall
  if (linked && ui.waiting) {
    const label =
      discordAwait === 'unchanged'
        ? t('bots.discord.setup.stillWaiting', 'Still waiting for Discord install…')
        : t('bots.discord.setup.waitingInstall', 'Finish adding Orca to your server in Discord…')
    return (
      <div className="space-y-4">
        <ConnectWaiting
          label={label}
          action={
            <Button size="sm" variant="ghost" onClick={actions.newLink}>
              {t('bots.discord.setup.newLink', 'Get a new link')}
            </Button>
          }
        />
        {ui.link && <InviteUrlRow {...ui.link} onCopy={actions.copyInvite} />}
      </div>
    )
  }

  const stepError = step.error ? botDiscordErrorMessage(step.error, hostName) : null
  const errorText = stepError ?? (linked ? ui.error : null)
  const choices = linked
    ? connectorBrowserChoices('cloud', { hostId: bot.hostId })
    : connectorBrowserChoices('loopback', { hostId: bot.hostId, pairedFallback: true })

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2.5">
        <StepCard
          n={1}
          title={t('bots.discord.setup.step1Title', 'Link your Discord account')}
          state={linked ? 'done' : 'active'}
        >
          {!linked && (
            <p className="pl-7 text-xs leading-relaxed text-muted-foreground">
              {t(
                'bots.discord.setup.step1Desc',
                'Sign in with Discord in your own browser so Orca knows which Discord account owns {{name}}. This step is personal and cannot be shared.',
                { name: bot.name }
              )}
            </p>
          )}
        </StepCard>
        <StepCard
          n={2}
          title={t('bots.discord.setup.step2Title', 'Add to Discord')}
          state={linked ? 'active' : 'upcoming'}
        >
          {!linked ? (
            <p className="pl-7 text-xs leading-relaxed text-muted-foreground">
              {t(
                'bots.discord.setup.step2Desc',
                'Install the Orca app into a server, or share a one-time invite with a server admin.'
              )}
            </p>
          ) : (
            <div className="space-y-3 pl-7">
              {ui.joinable.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t('bots.discord.setup.existingServers', 'Already installed in')}
                  </p>
                  {ui.joinable.map((s) => (
                    <div
                      key={s.guildId}
                      className="flex items-center gap-2.5 rounded-md border border-border bg-background px-2.5 py-1.5"
                    >
                      <DiscordIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{s.name}</span>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={ui.joiningGuildId !== null}
                        onClick={() => actions.join(s)}
                      >
                        {ui.joiningGuildId === s.guildId && (
                          <Loader2 className="size-3 animate-spin" />
                        )}
                        {t('bots.discord.setup.addToServer', 'Add')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              {canInstall ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t(
                      'bots.discord.setup.step2InviteHint',
                      'Installs the Orca app only — never links anyone’s Discord account. Approve it yourself or send this one-time invite to a server admin.'
                    )}
                  </p>
                  {ui.minting ? (
                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" />
                      {t('bots.discord.setup.preparingLink', 'Preparing invite link…')}
                    </p>
                  ) : (
                    ui.link && <InviteUrlRow {...ui.link} onCopy={actions.copyInvite} />
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {botDiscordErrorMessage('discord_capacity_reached', hostName)}
                </p>
              )}
            </div>
          )}
        </StepCard>
      </div>
      {errorText && (
        <p role="alert" className="text-sm text-destructive">
          {errorText}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" onClick={actions.close}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        {(!linked || canInstall) && (
          <ConnectorPageBrowserPicker
            bot={bot}
            service="Discord"
            label={
              linked
                ? t('bots.discord.setup.addToDiscord', 'Add to Discord')
                : t('bots.discord.setup.linkButton', 'Link Discord')
            }
            choices={choices}
            {...(linked && ui.link
              ? {
                  url: ui.link.authorizeUrl,
                  onBeforeOpen: actions.beforeInviteOpen,
                  onOpened: (d, page) => {
                    actions.inviteOpened(d)
                    if (page) {
                      requestAnimationFrame(() => focusOpenedBrowserLink(page))
                    }
                  }
                }
              : { onChoose: actions.link })}
            disabled={linked && (ui.minting || !ui.link)}
            className="w-auto"
            autoFocus
          />
        )}
      </DialogFooter>
    </div>
  )
}
