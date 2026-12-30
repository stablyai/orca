// The connector and what moves with it, on any host: the desktop app, Electron `orca serve` and orcad.
import type { LocalMessageTriggers } from '../local-connectors/message-triggers'
import { BotAvatarSync } from './bot-avatar-sync'
import { refreshLinearLoginsIfPresent } from './connector-linear-refresh'
import { withBotsCloudClient } from './bots-cloud-client'
import { createConnectorCloud } from './connector-cloud-install'
import { ConnectorGitHubInstallations } from './connector-github-installations'
import { ConnectorBotGoogle } from './connector-bot-google'
import { getGoogleConnect, onGoogleAccountWritten } from '../google/google-connect-slot'
import type { ConnectorRuntimeKind } from './connector-machine'
import { connectorAccount, connectorAccountCloudCall } from './connector-token-mint'
import { botAccessHost } from '../bots/access/bot-access-host'
import {
  botAccessSeenFile,
  createBotAccessRequestWatch
} from '../bots/access/bot-access-request-watch'
import {
  notifyBotCouldNotFinish,
  runtimeBotOwnerNotice
} from '../bots/automations/bot-could-not-finish'
import { WebhookHostService } from '../webhooks/webhook-host-service'
import { installComposioUpkeep } from '../runtime/rpc/methods/bots/composio/composio-upkeep'
import { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { withGitHubMembersTagged } from '../../shared/bot-types'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { installRuntimeLocalItemCards } from '../bots/items/bot-item-local-cards-runtime'
import { imessageConnectorOn } from '../imessage/imessage-switch'
import { installLocalThreadMute } from '../local-connectors/admission'
import { installTelegramHost } from '../telegram/telegram-host-install'
import { installLarkHost } from '../lark/lark-host-install'
import { installWecomHost } from '../wecom/wecom-host-install'
import { localLinkThreadMute } from './connector-thread-mute-saves'
import { splitBotsByOlderBuildSupport } from '../../shared/bots/sharing/bot-older-build-support'
import { createPhoneAccountAccess } from '../phone-account-access/phone-account-access-install'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { onOrcaCloudSessionInvalidated } from '../orca-profiles/cloud-session/profile-cloud-session-invalidation'

const LINEAR_LOGIN_REFRESH_DELAY_MS = 30_000

export type ConnectorHostOptions = {
  runtime: OrcaRuntimeService
  store: Store
  /** This host's own data folder, so the connector mints as its own account and install id. */
  userDataPath: string
  /** From the caller: a server never says it is a desktop. */
  kind: ConnectorRuntimeKind
  /** Quitting or relaunching: nothing new starts. */
  isFenced: () => boolean
}

export type ConnectorHost = {
  gitHubInstallations: ConnectorGitHubInstallations
  /** Refreshes Connect Linear's logins that are near their end, e.g. once the computer wakes. */
  refreshLinearLogins: () => void
  /** Phones signed in to this account may open this computer, once the network is ready. */
  startPhoneAccess: () => void
  /** Stops the host work's timers, and settles its last state write, for a host that stops. */
  stop: () => Promise<void>
}

/**
 * Sets the runtime's connector before any account hook can fire. Install even while signed out:
 * the connector is null only without Orca Cloud auth config, so a later sign-in needs no reinstall.
 */
export function installConnectorHost({
  runtime,
  store,
  userDataPath,
  kind,
  isFenced
}: ConnectorHostOptions): ConnectorHost {
  const account = () => connectorAccount(userDataPath)
  // The connector's own account sends a share's invite email too, so every host kind emails it.
  const authConfig = getOrcaCloudAuthConfig()
  runtime.parts.bots.botCloudAuth = authConfig.configured
    ? connectorAccountCloudCall(authConfig.config, userDataPath)
    : null
  const gitHubInstallations = new ConnectorGitHubInstallations({
    account,
    fetchState: () =>
      withBotsCloudClient(runtime.parts.bots.getConnectorCloud(), (client) => client.githubState())
  })
  const google = new ConnectorBotGoogle({
    bots: () => store.getBots(),
    accounts: () => getGoogleConnect()?.accounts() ?? null
  })
  const warnDropped = (error: unknown) =>
    console.warn('[webhooks] could not drop a deleted hook from its automation', error)
  const botFolder = (botId: string): string | null => {
    const bot = store.getBots().find((entry) => entry.id === botId)
    const folder = store.getFolderWorkspaces().find((entry) => entry.id === bot?.folderWorkspaceId)
    // Bot homes live under this host's ~/.orca/bots; a remote path is never written as a local one.
    return folder && !folder.connectionId ? folder.folderPath : null
  }
  const webhooks = new WebhookHostService({
    userDataPath,
    account,
    cloud: () => runtime.parts.bots.getConnectorCloud(),
    automations: {
      list: () => store.listAutomations(),
      runs: (automationId) => store.listAutomationRuns(automationId),
      setTriggers: (id, on) => {
        runtime.parts.commands.automations.update(id, { on }).catch(warnDropped)
      },
      remove: (id) => {
        runtime.parts.commands.automations.delete(id).catch(warnDropped)
      }
    },
    botFolder,
    botFolders: () =>
      store.getBots().flatMap((bot) => {
        const folder = botFolder(bot.id)
        return folder ? [folder] : []
      }),
    botExists: (botId) => store.getBots().some((entry) => entry.id === botId),
    newerAgentBotIds: () =>
      new Set(splitBotsByOlderBuildSupport(store.getBots()).newer.map((bot) => bot.id)),
    bot: (botId) => store.getBots().find((entry) => entry.id === botId),
    notifyOwner: (bot, automation, notice) =>
      notifyBotCouldNotFinish(runtimeBotOwnerNotice(runtime), bot, automation, notice),
    runForEvent: (automationId, event, gate) =>
      runtime.parts.commands.automations.runForEvent(automationId, event, gate)
  })
  const avatars = new BotAvatarSync({
    bots: runtime.parts.bots.records,
    cloud: () => runtime.parts.bots.getConnectorCloud()
  })
  runtime.parts.bots.setConnectorCloud(
    createConnectorCloud({
      runtime,
      store,
      userDataPath,
      kind,
      isFenced,
      gitHubInstallations,
      webhooks,
      google,
      onHelloAnswered: () => avatars.changed()
    })
  )
  const stops: (() => void | Promise<void>)[] = []
  // Only a host with Orca Cloud makes webhooks, as it alone hosts the connector.
  const connector = runtime.parts.bots.getConnectorCloud()
  const phoneAccess = createPhoneAccountAccess(runtime, kind, authConfig, userDataPath, account)
  runtime.parts.bots.phoneAccess = phoneAccess
  stops.push(() => phoneAccess?.stop())
  if (connector) {
    runtime.parts.commands.automations.setWebhooks(webhooks)
    const composio = installComposioUpkeep(runtime, webhooks)
    stops.push(
      () => webhooks.stop(),
      () => composio.stop(),
      // A sign-in or sign-out writes an account; Google on, its accounts or a share is a bot write.
      onGoogleAccountWritten(() => void google.refresh()),
      // A revoked sign-in runs no account hook, so clients would keep showing this host signed in.
      onOrcaCloudSessionInvalidated(() => runtime.parts.bots.notifyConnectorStatusChanged()),
      onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.bots, () => {
        connector.helloInputsChanged()
        runtime.parts.bots.notifyBotsChanged({ kinds: ['settings', 'bot'] })
      })
    )
    runtime.parts.events.clientEvents.on(
      (event) => {
        if (event.type === 'automationsChanged' || event.type === 'reposChanged') {
          webhooks.changed()
        }
        // A deleted bot, hook or automation leaves Composio triggers to remove.
        if (event.type === 'automationsChanged') {
          composio.soon()
        }
      },
      { consumesTerminalSideEffects: false }
    )
    runtime.parts.bots.onBotsWritten(() => webhooks.botsWritten())
    void webhooks.start()
  }
  // Once the account's orgs are known, people saved before orgs had rows go in each of them.
  gitHubInstallations.onChange(() => {
    const ids = gitHubInstallations.ids()
    for (const bot of store.getBots()) {
      if (withGitHubMembersTagged(bot, ids) !== bot) {
        runtime.parts.bots.records
          .update(bot.id, (saved) => ({ members: withGitHubMembersTagged(saved, ids).members }))
          .catch((error: unknown) => console.warn('[bots] could not tag GitHub people', error))
      }
    }
  })
  runtime.parts.bots.onBotsWritten(() => avatars.changed())
  stops.push(runtime.parts.bots.records.slackIcons.onStored((botId) => avatars.iconStored(botId)))
  // Turning bots on or off runs a pass of the pictures.
  stops.push(
    store.onSettingsChanged((updates) => {
      // On, what was owed goes; off, the bytes kept for retries are let go. Clients hear it too, so a
      // window that this host told its bots were off asks for their drawings again.
      if (updates.botsEnabled !== undefined) {
        avatars.changed()
        runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
      }
    })
  )
  // A team turning bots on or off, Orca Cloud answering again, or a sign-in: each is a real step for the
  // pictures, so one that failed to send goes then.
  stops.push(onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.bots, () => avatars.changed()))
  if (connector) {
    stops.push(connector.onBack((why) => avatars.retryOwed(why)))
  }
  avatars.changed()
  // The host's store of Request access asks for its bots: their list, and the phones' push of new ones.
  const accessWatch = createBotAccessRequestWatch({
    ...botAccessHost(runtime),
    botsEnabled: () => runtime.parts.bots.records.enabled(),
    notify: runtimeBotOwnerNotice(runtime).notify,
    changed: () => runtime.parts.bots.notifyBotAccessRequestsChanged(),
    seen: botAccessSeenFile(userDataPath),
    now: () => Date.now()
  })
  runtime.parts.bots.botAccessWatch = accessWatch
  runtime.parts.bots.connectorGitHubInstallations = gitHubInstallations
  stops.push(accessWatch.start())
  if (imessageConnectorOn()) {
    let stopped = false
    void import('../imessage/imessage-host')
      .then(({ installIMessageHost }) => {
        if (!stopped && !isFenced() && imessageConnectorOn()) {
          runtime.parts.bots.imessageHost = installIMessageHost({
            runtime,
            store,
            userDataPath,
            isFenced,
            kind
          })
        }
      })
      .catch(() => {})
    stops.push(() => {
      stopped = true
      runtime.parts.bots.imessageHost?.stop()
      runtime.parts.bots.imessageHost = null
    })
  }
  for (const source of ['telegram', 'lark'] as const) {
    installLocalThreadMute(source, localLinkThreadMute(store, source))
  }
  stops.push(() => {
    installLocalThreadMute('telegram', null)
    installLocalThreadMute('lark', null)
  })
  stops.push(installRuntimeLocalItemCards(runtime))
  const messageTriggers: LocalMessageTriggers = {
    automations: () => store.listAutomations(),
    run: (automationId, event, gate) =>
      runtime.parts.commands.automations.runForEvent(automationId, event, gate)
  }
  const telegramInstall = installTelegramHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      updateBot: (id, updater) => runtime.parts.bots.records.update(id, updater),
      messageTriggers,
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
    },
    onInstance: (service) => {
      runtime.parts.bots.telegramHost = service
    }
  })
  runtime.parts.bots.telegramHostLifecycle = telegramInstall
  stops.push(() => {
    runtime.parts.bots.telegramHostLifecycle = null
    return telegramInstall.stop()
  })
  const larkInstall = installLarkHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      messageTriggers,
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] }),
      onOwnerPaired: async (botId, appId, ownerOpenId, metadata) => {
        await runtime.parts.bots.records
          .update(botId, (saved) => ({
            larkApps: (saved.larkApps ?? []).map((entry) =>
              entry.appId === appId
                ? {
                    ...entry,
                    ownerOpenId,
                    ...(metadata?.botName ? { botName: metadata.botName } : {})
                  }
                : entry
            )
          }))
          .catch(() => undefined)
      }
    },
    onInstance: (service) => {
      runtime.parts.bots.larkHost = service
    }
  })
  runtime.parts.bots.larkHostLifecycle = larkInstall
  stops.push(() => {
    runtime.parts.bots.larkHostLifecycle = null
    return larkInstall.stop()
  })
  const wecomInstall = installWecomHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      updateBot: (id, updater) => runtime.parts.bots.records.update(id, updater),
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
    },
    onInstance: (service) => {
      runtime.parts.bots.wecomHost = service
    }
  })
  runtime.parts.bots.wecomHostLifecycle = wecomInstall
  stops.push(() => {
    runtime.parts.bots.wecomHostLifecycle = null
    return wecomInstall.stop()
  })
  // Connect Linear's login lasts a day: refresh it after startup's rush, and on wake where the host says.
  // Skip importing the Linear OAuth stack when no Linear workspace/token file exists on disk.
  let stopped = false
  const isLinearRefreshActive = () => !stopped && !isFenced()
  const refreshLinearLogins = () => {
    void refreshLinearLoginsIfPresent(isLinearRefreshActive).catch((error: unknown) =>
      console.warn('[linear] login refresh failed', error)
    )
  }
  const linearRefreshTimer = setTimeout(refreshLinearLogins, LINEAR_LOGIN_REFRESH_DELAY_MS)
  linearRefreshTimer.unref?.()
  stops.push(() => clearTimeout(linearRefreshTimer))
  return {
    gitHubInstallations,
    refreshLinearLogins,
    startPhoneAccess: () => phoneAccess?.start(),
    stop: async () => {
      stopped = true
      await Promise.all(stops.splice(0).map((stop) => Promise.resolve(stop())))
    }
  }
}
