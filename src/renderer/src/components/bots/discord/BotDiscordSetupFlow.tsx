// @protected-copy: drawn inside the security-surface setup dialog
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { DiscordIcon } from '@/components/icons/DiscordIcon'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { readHostBots, updateBot } from '@/lib/bot-catalog'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import {
  clearPendingDiscordInstall,
  readPendingDiscordInstall,
  refreshBotDiscord,
  rememberDiscordInstallReturnUrl,
  resumeDiscordInstallWatch,
  useBotDiscordFresh,
  useDiscordAwait,
  type DiscordWait
} from '@/lib/bots/connectors/bot-discord-state'
import { useBotGitHub } from '@/lib/bots/connectors/bot-github-state'
import { cancelConnectorConnect } from '@/lib/bots/connectors/connector-connect-state'
import { useResumeAfterConnect } from '@/lib/bots/connectors/use-resume-after-connect'
import { botDiscordServers, type Bot, type BotDiscordServer } from '#shared/bot-types'
import type {
  ConnectorDiscordGuild,
  ConnectorDiscordGuildListEntry
} from '#shared/connector-bot-discord-contract'
import {
  ConnectWaiting,
  ConnectorSetupHeader,
  SignedInAs,
  connectorSetupFor
} from '../connectors/connector-connect-parts'
import { useConfirmConnectorSignOut } from '../connectors/connector-sign-out-confirm'
import { signedOutHere } from '@/lib/host-copy/bot-host-copy'
import { botErrorMessage } from '../core/bot-presentation'
import type { useSetupStepAside } from '../connectors/connector-setup-surface'
import { OrcaCloudSignInDialogBody, orcaCloudSignInReason } from '../connectors/orca-cloud-sign-in'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { botDiscordErrorMessage } from './bot-discord-copy'
import {
  DiscordTwoStepView,
  INITIAL_DISCORD_INSTALL_UI,
  type DiscordInstallUiState
} from './BotDiscordSetupSteps'
import type { DiscordBrowserHandoff } from './DiscordSetupMount'
import { DiscordSetupProblem } from './DiscordSetupProblem'
import { DiscordSetupDoneView } from './DiscordTryItPreview'
import {
  botDiscordSetupStep,
  discordWorkspaceCapInfo,
  findNewlyConnectedDiscordGuild,
  offeredDiscordGuilds,
  withDiscordServer,
  type BotDiscordSetupStep
} from './discord-setup-step'
import type { DiscordInstallBaseline } from './use-discord-install-baseline'

type InstallStep = Extract<BotDiscordSetupStep, { kind: 'install' }>

function activeGitHubInstallations(bot: Bot, gh: ReturnType<typeof useBotGitHub>): number {
  return bot.github && gh.status === 'ready'
    ? gh.github.installations.filter(
        (e) => !(bot.github?.removedInstallationIds ?? []).includes(e.installationId)
      ).length
    : 0
}

/** Passes on the servers the user can add the bot to: all it isn't in, and the one being repaired. */
function loadJoinableGuilds(
  bot: Bot,
  repairGuildId: string | undefined,
  onLoaded: (joinable: ConnectorDiscordGuildListEntry[]) => void
): void {
  const existing = new Set(botDiscordServers(bot).map((e) => e.guildId))
  void botDiscordCalls(bot.hostId)
    .guilds()
    .then(
      (res) =>
        res.ok &&
        onLoaded(
          res.value.guilds.filter((e) => !existing.has(e.guildId) || e.guildId === repairGuildId)
        )
    )
}

/** Who setup runs as. With several accounts linked there is no single one to switch from. */
function DiscordSignedInLine({
  step,
  disabled,
  onNotYou
}: {
  step: InstallStep
  disabled: boolean
  onNotYou: (account: InstallStep['account']) => void
}) {
  const intlLocale = useIntlLocale()
  const { account } = step
  const { accounts } = step.state
  const several = accounts.length > 1
  return (
    <SignedInAs
      who={
        several
          ? new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
              accounts.map((entry) => `@${entry.username}`)
            )
          : `@${account.username}`
      }
      disabled={disabled}
      onNotYou={several ? null : () => onNotYou(account)}
    />
  )
}

export const DISCORD = { id: 'discord', Icon: DiscordIcon } as const

export function BotDiscordSetupFlow({
  bot,
  guildId,
  title,
  onClose,
  aside,
  waitRef,
  installBaseline,
  stopWait,
  doneServer,
  onDone,
  onBrowserOpen
}: {
  bot: Bot
  guildId?: string
  title: string
  onClose: () => void
  aside: ReturnType<typeof useSetupStepAside>
  waitRef: MutableRefObject<DiscordWait | null>
  installBaseline: DiscordInstallBaseline
  stopWait: () => void
  doneServer: BotDiscordServer | null
  onDone: (server: BotDiscordServer) => void
  onBrowserOpen?: DiscordBrowserHandoff
}) {
  const t = useTranslate()
  const hostName = useBotHostLabel(bot.hostId)
  const { view, freshReady } = useBotDiscordFresh(bot.hostId, bot.id)
  const gh = useBotGitHub(bot.hostId)
  const discordAwait = useDiscordAwait(bot.hostId)
  const confirmSignOut = useConfirmConnectorSignOut()
  const [ui, setUi] = useState<DiscordInstallUiState>(INITIAL_DISCORD_INSTALL_UI)
  const patch = useCallback(
    (next: Partial<DiscordInstallUiState>) => setUi((p) => ({ ...p, ...next })),
    []
  )
  const {
    read: readBaseline,
    offeredGuildIds,
    capture: captureBaseline,
    startWatch,
    reset: resetBaseline,
    attachingRef,
    attachFailed,
    setAttachFailed
  } = installBaseline
  const resumedWatchRef = useRef(false)
  const fetchedGuildsRef = useRef(false)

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
  const cap = discordWorkspaceCapInfo(bot, activeGitHubInstallations(bot, gh))
  const step = botDiscordSetupStep(view, signIn.connect, {
    doneServer,
    atCap: cap.atCap,
    usedWorkspaces: cap.used,
    repairGuildId: guildId
  })

  useEffect(() => {
    if (aside.away && signIn.connect.status !== 'waiting' && discordAwait !== 'checking') {
      aside.comeBack()
    }
  }, [aside, signIn.connect.status, discordAwait])

  const mintInvite = useCallback(async () => {
    patch({ minting: true, error: null })
    const res = await botDiscordCalls(bot.hostId).install()
    if (!res.ok) {
      patch({ minting: false, error: botDiscordErrorMessage(res.error, hostName) })
      return
    }
    rememberDiscordInstallReturnUrl(res.value.authorizeUrl)
    patch({ minting: false, link: res.value })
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
    if (view.status === 'ready') {
      const guilds = view.discord.guilds
      if (!readBaseline() && freshReady) {
        captureBaseline(guilds)
      }
      const baseline = readBaseline()
      if (baseline) {
        if (!attachFailed && findNewlyConnectedDiscordGuild(guilds, baseline, guildId)) {
          return
        }
        if (freshReady && !resumedWatchRef.current) {
          resumedWatchRef.current = true
          const pending = readPendingDiscordInstall(bot.hostId, bot.id)
          waitRef.current = resumeDiscordInstallWatch(bot.hostId, pending, waitRef.current)
        }
      }
    }
    if (!fetchedGuildsRef.current) {
      fetchedGuildsRef.current = true
      loadJoinableGuilds(bot, guildId, (joinable) => patch({ joinable }))
    }
    if (canInstall && !repairReady && !aside.away && !ui.link && !ui.minting && !ui.error) {
      void mintInvite()
    }
  }, [
    inInstall,
    canInstall,
    repairReady,
    aside.away,
    attachFailed,
    freshReady,
    ui.link,
    ui.minting,
    ui.error,
    bot,
    guildId,
    mintInvite,
    view,
    patch,
    waitRef,
    readBaseline,
    captureBaseline
  ])

  const attachServer = useCallback(
    async (server: BotDiscordServer) => {
      if (attachingRef.current) {
        return
      }
      attachingRef.current = true
      try {
        await updateBot(bot, { discordServers: withDiscordServer(botDiscordServers(bot), server) })
        clearPendingDiscordInstall(bot.hostId)
        stopWait()
        patch({ waiting: false })
        onDone(server)
        aside.comeBack()
      } catch (error) {
        attachingRef.current = false
        fetchedGuildsRef.current = false
        patch({ waiting: false })
        setAttachFailed(true)
        toast.error(botErrorMessage(error))
      }
    },
    [bot, aside, patch, stopWait, onDone, attachingRef, setAttachFailed]
  )

  useEffect(() => {
    const baseline = readBaseline()
    if (!inInstall || attachFailed || view.status !== 'ready' || !baseline) {
      return
    }
    const fresh = findNewlyConnectedDiscordGuild(view.discord.guilds, baseline, guildId)
    if (fresh) {
      void attachServer({ guildId: fresh.guildId, guildName: fresh.name })
    }
  }, [inInstall, attachFailed, view, guildId, attachServer, readBaseline])

  const startInstallWatch = () => {
    if (!ui.link) {
      return
    }
    setAttachFailed(false)
    startWatch(ui.link.expiresAt)
  }

  const offered =
    view.status === 'ready' ? offeredDiscordGuilds(bot, view.discord.guilds, offeredGuildIds) : []

  const attachOffered = async (entry: ConnectorDiscordGuild) => {
    patch({ joiningGuildId: entry.guildId, error: null })
    await attachServer({ guildId: entry.guildId, guildName: entry.name })
    patch({ joiningGuildId: null })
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

  const switchAccount = async (account: InstallStep['account']) => {
    const signOut = { source: 'discord' as const, username: account.username }
    if (await confirmSignOut(readHostBots(bot.hostId), signOut)) {
      stopWait()
      clearPendingDiscordInstall(bot.hostId)
      resetBaseline()
      fetchedGuildsRef.current = false
      patch({ waiting: false, error: null, joinable: [], joiningGuildId: null })
      await signIn.anotherAccount(
        () => botDiscordCalls(bot.hostId).unlink({ userId: account.userId }),
        bot
      )
    }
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
  const signedInLine =
    step.kind === 'install' ? (
      <DiscordSignedInLine
        step={step}
        disabled={ui.joiningGuildId !== null}
        onNotYou={(account) => void switchAccount(account)}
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
      {(step.kind === 'cap' || step.kind === 'failed') && (
        <DiscordSetupProblem bot={bot} hostName={hostName} step={step} onClose={onClose} />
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
          offered={offered}
          discordAwait={discordAwait}
          actions={{
            close: onClose,
            link: (d) => void signIn.start({ bot, destination: d }),
            addOffered: (entry) => void attachOffered(entry),
            join: (entry) => void joinExisting(entry),
            beforeInviteOpen: (d, opening, cancel) => {
              startInstallWatch()
              return d === 'regular' ? undefined : onBrowserOpen?.(opening, cancel)
            },
            inviteOpened: (d) => {
              patch({ waiting: true })
              if (d !== 'regular') {
                aside.stepAside()
              }
            },
            copyInvite: startInstallWatch,
            newLink: () => {
              patch({ waiting: false })
              void mintInvite()
            }
          }}
        />
      )}
      {step.kind === 'done' && (
        <DiscordSetupDoneView
          bot={bot}
          server={step.server}
          account={step.account}
          view={view}
          asker={by ?? undefined}
          onClose={onClose}
        />
      )}
    </>
  )
}
