// @protected-copy: drawn inside the security-surface setup dialog
import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { DiscordIcon } from '@/components/icons/DiscordIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { readHostBots, updateBot } from '@/lib/bot-catalog'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import {
  awaitDiscordChange,
  refreshBotDiscord,
  rememberDiscordInstallReturnUrl,
  stopAwaitingDiscord,
  useBotDiscord,
  useDiscordAwait,
  type DiscordWait
} from '@/lib/bot-discord-state'
import { useBotGitHub } from '@/lib/bot-github-state'
import { cancelConnectorConnect } from '@/lib/connector-connect-state'
import { openConnectorPageIn } from '@/lib/connector-page-browser-open'
import type { ConnectorBrowser } from '@/lib/connector-page-browser-policy'
import { useResumeAfterConnect } from '@/lib/use-resume-after-connect'
import { botDiscordServers, type Bot, type BotDiscordServer } from '../../../../../shared/bot-types'
import {
  BOT_DISCORD_OFF,
  type ConnectorDiscordGuildListEntry
} from '../../../../../shared/connector-bot-discord-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../../../shared/connector-bot-slack-contract'
import { BotHostSignInButton } from '../BotHostSignInButton'
import {
  ConnectWaiting,
  ConnectorSetupHeader,
  SignedInAs,
  connectorSetupFor
} from '../connector-connect-parts'
import { ConnectorTryIt } from '../ConnectorTryIt'
import { useConfirmConnectorSignOut } from '../connector-sign-out-confirm'
import { signedOutHere } from '../bot-host-copy'
import { botErrorMessage } from '../bot-presentation'
import type { useSetupStepAside } from '../connector-setup-surface'
import { OrcaCloudSignInDialogBody, orcaCloudSignInReason } from '../orca-cloud-sign-in'
import { useBotHostLabel } from '../use-bot-host-label'
import { botDiscordErrorMessage, discordMention } from './bot-discord-copy'
import { DiscordTwoStepView, type DiscordInstallUiState } from './BotDiscordSetupSteps'
import {
  botDiscordSetupStep,
  discordWorkspaceCapInfo,
  findNewlyConnectedDiscordGuild,
  withDiscordServer
} from './discord-setup-step'

export const DISCORD = { id: 'discord', Icon: DiscordIcon } as const

export function BotDiscordSetupFlow({
  bot,
  guildId,
  title,
  onClose,
  aside
}: {
  bot: Bot
  guildId?: string
  title: string
  onClose: () => void
  aside: ReturnType<typeof useSetupStepAside>
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const hostName = useBotHostLabel(bot.hostId)
  const view = useBotDiscord(bot.hostId)
  const gh = useBotGitHub(bot.hostId)
  const discordAwait = useDiscordAwait(bot.hostId)
  const confirmSignOut = useConfirmConnectorSignOut()
  const [doneServer, setDoneServer] = useState<BotDiscordServer | null>(null)
  const [ui, setUi] = useState<DiscordInstallUiState>({
    link: null,
    minting: false,
    error: null,
    waiting: false,
    joinable: [],
    joiningGuildId: null
  })
  const patch = useCallback(
    (next: Partial<DiscordInstallUiState>) => setUi((p) => ({ ...p, ...next })),
    []
  )
  const waitRef = useRef<DiscordWait | null>(null)
  const baselineRef = useRef<ReadonlySet<string> | null>(null)
  const fetchedGuildsRef = useRef(false)
  const attachingRef = useRef(false)

  const signIn = useResumeAfterConnect(bot.hostId, 'discord', {
    owner: `discord-setup:${bot.hostId}:${bot.id}`,
    onStepAside: aside.stepAside,
    away: aside.away,
    onLinked: () => {
      fetchedGuildsRef.current = false
      patch({ joinable: [] })
      void refreshBotDiscord(bot.hostId)
    }
  })
  const activeGh =
    bot.github && gh.status === 'ready'
      ? gh.github.installations.filter(
          (e) => !(bot.github?.removedInstallationIds ?? []).includes(e.installationId)
        ).length
      : 0
  const cap = discordWorkspaceCapInfo(bot, activeGh)
  const step = botDiscordSetupStep(view, signIn.connect, {
    doneServer,
    atCap: cap.atCap,
    usedWorkspaces: cap.used,
    repairGuildId: guildId
  })

  useEffect(() => {
    if (aside.away && signIn.connect.status !== 'waiting' && !ui.waiting) {
      aside.comeBack()
    }
  }, [aside, signIn.connect.status, ui.waiting])
  useEffect(
    () => () => {
      if (waitRef.current) {
        stopAwaitingDiscord(bot.hostId, waitRef.current)
      }
    },
    [bot.hostId]
  )

  const mintInvite = useCallback(async () => {
    patch({ minting: true, error: null })
    const res = await botDiscordCalls(bot.hostId).install()
    if (!res.ok) {
      patch({ minting: false, error: botDiscordErrorMessage(res.error, hostName) })
      return null
    }
    rememberDiscordInstallReturnUrl(res.value.authorizeUrl)
    patch({ minting: false, link: res.value })
    return res.value
  }, [bot.hostId, hostName, patch])

  const inInstall = step.kind === 'install'
  const canInstall = step.kind === 'install' && step.state.canInstall
  const repairReady =
    Boolean(guildId) &&
    view.status === 'ready' &&
    view.discord.guilds.some((e) => e.guildId === guildId && e.installed && e.joined)

  useEffect(() => {
    if (!inInstall) {
      return
    }
    if (!baselineRef.current && view.status === 'ready') {
      baselineRef.current = new Set([
        ...botDiscordServers(bot).map((e) => e.guildId),
        ...view.discord.guilds.filter((e) => e.installed && e.joined).map((e) => e.guildId)
      ])
    }
    if (!fetchedGuildsRef.current) {
      fetchedGuildsRef.current = true
      const existing = new Set(botDiscordServers(bot).map((e) => e.guildId))
      void botDiscordCalls(bot.hostId)
        .guilds()
        .then(
          (res) =>
            res.ok &&
            patch({
              joinable: res.value.guilds.filter(
                (e) => !existing.has(e.guildId) || e.guildId === guildId
              )
            })
        )
    }
    if (canInstall && !repairReady && !ui.link && !ui.minting && !ui.error) {
      void mintInvite()
    }
  }, [
    inInstall,
    canInstall,
    repairReady,
    ui.link,
    ui.minting,
    ui.error,
    bot,
    guildId,
    mintInvite,
    view,
    patch
  ])

  const attachServer = useCallback(
    async (server: BotDiscordServer) => {
      if (attachingRef.current) {
        return
      }
      attachingRef.current = true
      try {
        await updateBot(bot, { discordServers: withDiscordServer(botDiscordServers(bot), server) })
        if (waitRef.current) {
          stopAwaitingDiscord(bot.hostId, waitRef.current)
          waitRef.current = null
        }
        patch({ waiting: false })
        setDoneServer(server)
        aside.comeBack()
      } catch (error) {
        attachingRef.current = false
        toast.error(botErrorMessage(error))
      }
    },
    [bot, aside, patch]
  )

  useEffect(() => {
    if (!inInstall || view.status !== 'ready' || !baselineRef.current) {
      return
    }
    const fresh = findNewlyConnectedDiscordGuild(view.discord.guilds, baselineRef.current, guildId)
    if (fresh) {
      void attachServer({ guildId: fresh.guildId, guildName: fresh.name })
    }
  }, [inInstall, view, guildId, attachServer])

  const openInviteIn = async (destination: ConnectorBrowser) => {
    const link = ui.link ?? (await mintInvite())
    if (!link) {
      return
    }
    patch({ waiting: true })
    waitRef.current = awaitDiscordChange(bot.hostId)
    if (
      !(await openConnectorPageIn(
        destination,
        bot,
        link.authorizeUrl,
        new AbortController().signal,
        {
          onOpenedInOrca: aside.stepAside
        }
      ))
    ) {
      patch({ waiting: false })
    }
  }

  const joinExisting = async (entry: ConnectorDiscordGuildListEntry) => {
    patch({ joiningGuildId: entry.guildId, error: null })
    const res = await botDiscordCalls(bot.hostId).join({ guildId: entry.guildId })
    if (!res.ok) {
      patch({ joiningGuildId: null, error: botDiscordErrorMessage(res.error, hostName) })
      return
    }
    patch({ joiningGuildId: null })
    await refreshBotDiscord(bot.hostId)
    await attachServer({ guildId: res.value.guild.guildId, guildName: res.value.guild.name })
  }

  if (step.kind === 'failed' && signedOutHere(step, hostName)) {
    return (
      <OrcaCloudSignInDialogBody
        title={title}
        reason={orcaCloudSignInReason('discord')}
        onCancel={onClose}
        onSignedIn={() => refreshBotDiscord(bot.hostId)}
      />
    )
  }

  const done = step.kind === 'done'
  const by = done ? step.account?.displayName || step.account?.username : null
  const byText = by
    ? t('bots.discord.connection.installedBy', 'installed by {{name}}', { name: by })
    : null
  const retryable =
    step.kind === 'failed' && step.code !== BOT_DISCORD_OFF && step.code !== 'discord_not_allowed'
  const errBody =
    step.kind === 'cap'
      ? t(
          'bots.discord.setup.workspaceCap',
          '{{name}} is using {{used}} of {{limit}} connector workspace slots across Linear, GitHub, and Discord (Discord also uses 1 slot for direct messages). Remove a workspace before adding another server.',
          { name: bot.name, used: step.used, limit: step.limit }
        )
      : step.kind === 'failed'
        ? botDiscordErrorMessage(step.code, hostName)
        : null
  const way = (key: string, text: string) => ({ key, shown: text, copy: text })

  const signedInLine =
    step.kind === 'install' ? (
      <SignedInAs
        who={
          step.state.accounts.length > 1
            ? new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
                step.state.accounts.map((entry) => `@${entry.username}`)
              )
            : `@${step.account.username}`
        }
        disabled={ui.joiningGuildId !== null}
        onNotYou={
          step.state.accounts.length > 1
            ? null
            : () =>
                void (async () => {
                  const signOut = {
                    source: 'discord' as const,
                    username: step.account.username
                  }
                  if (await confirmSignOut(readHostBots(bot.hostId), signOut)) {
                    if (waitRef.current) {
                      stopAwaitingDiscord(bot.hostId, waitRef.current)
                      waitRef.current = null
                    }
                    fetchedGuildsRef.current = false
                    patch({ waiting: false, error: null, joinable: [], joiningGuildId: null })
                    await signIn.anotherAccount(
                      () => botDiscordCalls(bot.hostId).unlink({ userId: step.account.userId }),
                      bot
                    )
                  }
                })()
        }
      />
    ) : undefined

  return (
    <>
      <ConnectorSetupHeader
        connector={DISCORD}
        title={
          done
            ? t('bots.discord.setup.isOn', '{{name}} is in Discord', { name: bot.name })
            : step.kind === 'install'
              ? title
              : t('bots.discord.setup.connectTitle', 'Connect Discord')
        }
        intro={done ? '' : connectorSetupFor(bot, hostName)}
        line={done ? [step.server.guildName, byText].filter(Boolean).join(' · ') : signedInLine}
        done={done}
      />
      {step.kind === 'checking' && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('bots.discord.setup.checking', 'Checking Discord…')}
        </p>
      )}
      {errBody && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{errBody}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t('bots.discord.setup.close', 'Close')}
            </Button>
            {step.kind === 'failed' && step.code === BOT_SLACK_DESKTOP_ERRORS.signedOut ? (
              <BotHostSignInButton bot={bot} onClose={onClose} />
            ) : (
              retryable && (
                <Button onClick={() => void refreshBotDiscord(bot.hostId)}>
                  {t('bots.discord.setup.retry', 'Try again')}
                </Button>
              )
            )}
          </DialogFooter>
        </div>
      )}
      {step.kind === 'waiting-link' && (
        <ConnectWaiting
          label={t('bots.discord.connect.waiting', 'Finish linking Discord in your browser…')}
          onCancel={() => cancelConnectorConnect(bot.hostId, 'discord')}
        />
      )}
      {(step.kind === 'link' || step.kind === 'install') && (
        <DiscordTwoStepView
          bot={bot}
          hostName={hostName}
          step={step}
          ui={ui}
          discordAwait={discordAwait}
          actions={{
            close: onClose,
            link: (d) => void signIn.start({ bot, destination: d }),
            join: (entry) => void joinExisting(entry),
            invite: (d) => void openInviteIn(d),
            newLink: () => {
              patch({ waiting: false })
              void mintInvite()
            }
          }}
        />
      )}
      {step.kind === 'done' && (
        <div className="space-y-4">
          <ConnectorTryIt
            heading={t('bots.discord.setup.tryIt', 'Try it in any channel Orca can see')}
            ways={[
              way('general', '@Orca summarize today’s deploy'),
              way('named', `${discordMention(bot)} check staging logs`)
            ]}
            note={t(
              'bots.discord.setup.doneNote',
              'Only you can ask {{name}} right now. Add people or Discord roles anytime in Connectors.',
              { name: bot.name }
            )}
          />
          <DialogFooter>
            <Button autoFocus onClick={onClose}>
              {t('bots.discord.setup.finish', 'Done')}
            </Button>
          </DialogFooter>
        </div>
      )}
    </>
  )
}
