import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import { ConnectorBotPurposes } from './connector-bot-purposes'
import { toldTeamOf, withTeamOffers } from '../bots/team-share/team-offers'
import { onTeamSharingSwitched, teamSharingOn } from '../bots/team-share/team-sharing-switch'
import type { ConnectorBotGoogle } from './connector-bot-google'
import {
  CONNECTOR_CLOUD_BOT_OFFERS_FEATURE,
  CONNECTOR_REPLIES_STOP_COVERED_FEATURE,
  leaveThreadCloudFeature
} from '#shared/connector-cloud-features'
import { installConnectorStopCoverage } from '../native-chat/agent-session-journal/connector-replies/journal-connector-stop-coverage'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { outsideActiveRpcCall } from '../runtime/rpc/callers/active-call'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { takesSharePhones } from './connector-share-phones'
import { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { ConnectorCloud } from './connector-cloud'
import { resolveConnectorOrigin } from './connector-origin'
import type { ConnectorGitHubInstallations } from './connector-github-installations'
import type { ConnectorRuntimeKind } from './connector-machine'
import { connectorBots, displayText, type ConnectorPlacesStore } from './connector-places'
import { connectorAccount, desktopConnectorCredentials } from './connector-token-mint'
import * as shares from '../bots/sharing/bot-team-share-deliveries'
import { connectorTriggers, runTriggerDelivery } from './connector-triggers'
import { hostNeedsConnector } from './connector-connection-need'
import type { WebhookHostService } from '../webhooks/webhook-host-service'
import { deliveriesToTake } from '../bots/move/bot-move-intake'
import { botMarksHeard, botMarksSaid, type BotMarkStore } from '../bots/move/bot-move-server'
import { botPlaceMigrationOnHello } from '../automations/bot-automation-ref-migration'
import { turnAutomations } from './connector-turn-automations'
import { eventRun, takingAutomation } from '../automations/automation-trigger-runs'
import { BotPrWaker } from '../bots/automations/bot-pr-events'
import { botGitHubOf } from '../bots/github/bot-github-runtime'
import {
  handleBotItemAnswerDelivery,
  runtimeBotItemAnswerDeps
} from '../bots/items/bot-item-answer-admission'
import { installRuntimeBotItemSlackDrain } from '../bots/items/bot-item-question-origin-runtime'
import { cancelConnectorConnectsForAccountChange } from './connector-connect'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { handleThreadMute, type ThreadMuteDeps } from './connector-thread-mute'
import { threadMuteSaves, threadMuteSaving } from './connector-thread-mute-saves'
import { answerOffer, dropAllOffers } from '../bots/connectors/bot-offered-files'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import { backfillOpaqueSlackPlaces } from '../external-conversations/external-conversation-slack-place-backfill'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'

// A slow GitHub read holds the first hello only this long; a later answer still says a new one.
const FIRST_GITHUB_ANSWER_WAIT_MS = 3_000

export type ConnectorCloudStore = ConnectorPlacesStore &
  BotMarkStore &
  ExternalConversationLinkStore &
  Pick<
    RuntimeStore,
    | 'getSettings'
    | 'onSettingsChanged'
    | 'flushPendingOrThrowAsync'
    | 'listAutomations'
    | 'listAutomationRuns'
  >

export type ConnectorCloudHost = {
  runtime: OrcaRuntimeService
  store: ConnectorCloudStore
  /** This host's own data folder: its Orca account and install id, never another computer's. */
  userDataPath: string
  kind: ConnectorRuntimeKind
  isFenced: () => boolean
  gitHubInstallations: ConnectorGitHubInstallations
  webhooks: Pick<
    WebhookHostService,
    'receive' | 'notice' | 'helloAnswered' | 'pausing' | 'onConfirmed'
  >
  google: ConnectorBotGoogle
  /** Called right after a PUT /hello succeeds on the cloud. */
  onHelloAnswered?: () => void
}

/** The connector acts as this host's own signed-in Orca account; null without Orca Cloud auth config. */
export function createConnectorCloud({
  runtime,
  store,
  userDataPath,
  kind,
  isFenced,
  gitHubInstallations,
  webhooks,
  google,
  onHelloAnswered
}: ConnectorCloudHost): ConnectorCloud | null {
  const auth = getOrcaCloudAuthConfig()
  if (!auth.configured) {
    return null
  }
  const environment = getAppEnvironment()
  // With the people of a bot's team who have not answered yet: the cloud offers it to them.
  // Not those of another account than the one signed in here: the cloud knows them as that one's.
  const ourTriggers = () => {
    const others = new Set(store.parts.bots.getBotOldOwners().map(([id]) => id))
    const ours = store.listAutomations().filter(({ bot }) => !bot || !others.has(bot.botId))
    return connectorTriggers(ours, (hookId) => webhooks.pausing(hookId))
  }
  const sharedBots = () =>
    withTeamOffers(store.parts.bots.getOurBots(), (id) =>
      runtime.parts.bots.records.shareRoles.offeringTeam(id)
    )
  const purposes = new ConnectorBotPurposes({ bots: sharedBots })
  // A share or a bot's edit is a bot write; a SOUL.md edit alone is read on the next one.
  runtime.parts.bots.onBotsWritten(() => void purposes.refresh())
  installConnectorStopCoverage(
    () =>
      runtime.parts.bots
        .getConnectorCloud()
        ?.cloudFeatures()
        ?.has(CONNECTOR_REPLIES_STOP_COVERED_FEATURE) === true
  )
  const migratePlaces = botPlaceMigrationOnHello(
    {
      list: () => store.listAutomations(),
      update: (id, patch, unchangedSince) =>
        outsideActiveRpcCall(() =>
          runtime.parts.commands.automations.update(id, patch, { unchangedSince })
        )
    },
    () => runtime.parts.bots.getConnectorCloud()?.refResolver() ?? null
  )
  const prWaker = new BotPrWaker({
    record: runtime.parts.bots.botWork,
    now: Date.now,
    send: (address, deliveryId, message) => {
      const seam = runtime.parts.bots.getExternalConversationSeam()
      if (!seam) {
        throw new Error('connectors_disabled')
      }
      return seam.send(runtimeConversationHost(runtime), address, deliveryId, message)
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()),
    // A chat worker's newest journal write, else when its Dispatch settled. Only this host's workers
    // match a PR today, so a paired server's never reach here.
    workerActivity: async (dispatchId) => {
      const { readDispatchWorkers } =
        await import('../runtime/rpc/methods/orchestration/worker/session-workers-method')
      const [worker] = await readDispatchWorkers(runtime, [dispatchId])
      if (!worker) {
        return null
      }
      const chat = getStructuredAgentSessionHost()
      const lastWrite =
        worker.chatSessionId && chat
          ? await chat
              .readJournal(worker.chatSessionId, (reads) => reads.lastActivityAt())
              .catch(() => 0)
          : 0
      return {
        working: worker.state === 'working',
        lastActiveAt: lastWrite > 0 ? lastWrite : worker.settledAt
      }
    }
  })
  // Batches held when Orca last quit go out when due.
  prWaker.resume()
  if (store.getBots().length > 0) {
    setImmediate(() => {
      try {
        if (backfillOpaqueSlackPlaces(store) > 0) {
          runtime.parts.bots.notifyBotsChanged({ kinds: ['threads'] })
        }
      } catch (error) {
        console.warn('[connectors] startup Slack coordinate backfill failed', error)
      }
    }).unref?.()
  }
  const muteDeps = threadMuteDeps(runtime, store)
  const endDevices = async (botId: string, accountId: string): Promise<boolean> =>
    (await runtime.parts.host.botShareDevices?.revokeBotShareDevices(botId, accountId)) ?? false
  function botInventory() {
    const bots = sharedBots()
    const { shareRoles } = runtime.parts.bots.records
    const enabled = runtime.parts.bots.records.enabled()
    const features = runtime.parts.bots.getConnectorCloud()?.cloudFeatures() ?? null
    return {
      github: bots.some((bot) => bot.github),
      project: (ids: readonly string[]) =>
        connectorBots(
          { getBots: () => bots },
          enabled,
          ids,
          features,
          (botId) => purposes.of(botId),
          (botId) => google.works(botId),
          {
            everyoneOf: (botId) => toldTeamOf(shareRoles, botId),
            someMember: (botId) => isBotLevelsReleased() && shareRoles.someMember(botId)
          }
        )
    }
  }
  const slackDrain = installRuntimeBotItemSlackDrain(runtime)
  const origin = resolveConnectorOrigin(process.env, environment.isPackaged())
  const cloudOffersOwners = () =>
    runtime.parts.bots
      .getConnectorCloud()
      ?.cloudFeatures()
      ?.has(CONNECTOR_CLOUD_BOT_OFFERS_FEATURE) === true
  /** As the lists of bots were last told. After a change of the account the cloud has yet to answer. */
  let offersOwners = false
  return new ConnectorCloud({
    userDataPath,
    origin,
    isFenced,
    account: () => connectorAccount(userDataPath),
    ...desktopConnectorCredentials(auth.config, userDataPath),
    onStatusChanged: () => {
      offersOwners &&= cloudOffersOwners()
      runtime.parts.bots.notifyConnectorStatusChanged()
    },
    onAccountChanged: () => runtime.parts.bots.records.oldOwners.settle(),
    onAccountSwitched: () => {
      cancelConnectorConnectsForAccountChange()
      botGitHubOf(runtime.parts.bots).connects.drop()
      slackDrain.resetForSwitch()
      runtime.parts.bots.records.oldOwners.settle()
      void dropAllOffers().catch((error: unknown) =>
        console.warn('[bots] files offered in Teams stayed', error)
      )
    },
    replyJournal: () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null,
    onRepliesSettled: (externalId) => slackDrain.onConversationSettled(externalId),
    onRefillItemAsks: () => slackDrain.refreshOpenCards(),
    botItemNumbers: () => runtime.parts.bots.botItems.numbers.known(),
    machine: {
      runtime: kind,
      orcaVersion: environment.getVersion(),
      hostName: () => runtime.parts.host.readMachineName(),
      ownerName: () => displayText(runtime.parts.bots.getConnectorCloud()?.orcaAccountName() ?? ''),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      resetConversations: () => runtime.parts.bots.getExternalConversationSeam()?.resetAccount(),
      conversationHost: () => runtimeConversationHost(runtime),
      bots: () => {
        const { project, github } = botInventory()
        return project(github ? gitHubInstallations.ids() : [])
      },
      previewBots: () => gitHubInstallations.snapshot(botInventory()),
      botMarks: {
        said: (account) => botMarksSaid(store, account),
        heard: (...args) => botMarksHeard(store, ...args)
      },
      beforeFirstHello: async () => {
        await Promise.all([
          runtime.parts.host.machineNameReady(),
          purposes.refresh(),
          google.refresh(),
          store.getBots().some((bot) => bot.github)
            ? gitHubInstallations.firstAnswer(FIRST_GITHUB_ANSWER_WAIT_MS)
            : undefined
        ])
      },
      sharesSaved: () => runtime.parts.bots.records.sharesSaved(),
      triggers: ourTriggers,
      deliveriesToTake: (raws) => deliveriesToTake(runtime, raws),
      runTrigger: (delivery) =>
        runTriggerDelivery(
          {
            automations: store.listAutomations(),
            bots: store.getBots(),
            webhook: (call, event) => webhooks.receive(call, event),
            run: (id, event) => runtime.parts.commands.automations.runForEvent(id, event)
          },
          delivery
        ),
      turnAutomations: (entries) =>
        turnAutomations(store.listAutomations(), store.getBots(), entries, {
          takes: (id, event) =>
            takingAutomation(store, id, event) !== null && !eventRun(store, id, event),
          run: (id, event, inTurn) =>
            runtime.parts.commands.automations.runForEvent(id, event, inTurn)
        }),
      // Connectors off: no seam, so no bot thread to mute.
      threadMute: (delivery, record, carriedBefore) =>
        runtime.parts.bots.getExternalConversationSeam()
          ? handleThreadMute(muteDeps, delivery, record, carriedBefore)
          : null,
      webhookNotice: async (delivery) => webhooks.notice(delivery),
      fileWanted: (delivery) =>
        answerOffer(delivery, {
          origin,
          isDeleted: ({ botId, sessionId }) =>
            !runtime.parts.bots.records.list().some(({ id }) => id === botId) ||
            getStructuredAgentSessionHost()?.deps.store.deletedChats.hasSession(sessionId) === true
        }),
      prEvent: (delivery) => prWaker.handle(delivery.deliveryId, delivery.event),
      // A name for somebody of the team who has not answered: the team's list has it.
      shareResolved: async (delivery) =>
        runtime.parts.bots.botTeamEveryone?.offers(delivery) === true ||
        (await outsideActiveRpcCall(() =>
          shares.resolveBotShareInvite(runtime.parts.bots.records, delivery, endDevices)
        )),
      shareAccept: async (delivery) => {
        await runtime.parts.bots.botTeamEveryone?.answered(delivery)
        return await shares.acceptBotShare(
          {
            bots: runtime.parts.bots.records,
            accessOf: (person) => runtime.parts.bots.records.shareRoles.accessOf(person),
            mintOffer: async (ask) => {
              if (!runtime.parts.host.botShareDevices) {
                throw new Error('share_offer_unavailable')
              }
              return await runtime.parts.host.botShareDevices.mintBotShareOffer(ask)
            },
            revokeDevices: endDevices,
            putOffer: (...offer) =>
              shares.putBotShareOffer(runtime.parts.bots.getConnectorCloud(), ...offer),
            markAccepted: (answer) =>
              shares.answerBotShare(runtime.parts.bots.records, answer, Date.now())
          },
          delivery
        )
      },
      takesSharePhones: () => takesSharePhones(runtime, kind),
      shareDeclined: async (delivery) => {
        await runtime.parts.bots.botTeamEveryone?.answered(delivery)
        return await shares.answerBotShare(
          runtime.parts.bots.records,
          { ...delivery, answer: 'declined' },
          Date.now()
        )
      },
      shareSend: {
        hostKey: () =>
          teamSharingOn() ? (runtime.parts.host.botShareDevices?.getE2EEPublicKey() ?? null) : null,
        deliver: async (delivery) =>
          runtime.parts.host.botShareDevices
            ? await runtime.parts.host.botShareDevices.deliverBotShareHeldMessage(delivery)
            : { outcome: 'refused', reason: 'unknown_device' }
      },
      itemAnswer: (delivery) =>
        handleBotItemAnswerDelivery(runtimeBotItemAnswerDeps(runtime), delivery),
      helloAnswered: (answer, webhookEndsTo) => {
        webhooks.helloAnswered(answer, webhookEndsTo)
        migratePlaces()
        slackDrain.onHello()
        const features = runtime.parts.bots.getConnectorCloud()?.cloudFeatures()
        if (cloudOffersOwners() !== offersOwners) {
          offersOwners = cloudOffersOwners()
          runtime.parts.bots.notifyBotsChanged({ kinds: ['bot'] })
        }
        if (features?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE)) {
          // Also where no bot answers on GitHub: the first chat's commits need the app's name.
          gitHubInstallations.appUser()
        }
        if (teamSharingOn()) {
          void shares.markReachedBotShares(
            runtime.parts.bots.records,
            runtime.parts.host.botShareDevices?.reachedAccounts() ?? new Map(),
            Date.now()
          )
        }
        onHelloAnswered?.()
      },
      wantsConnection: () =>
        // The cloud lets a bot go only from a computer that it hears from.
        runtime.parts.bots.records.departures.moving().size > 0 ||
        hostNeedsConnector(sharedBots(), ourTriggers()),
      onHelloInputsChanged: (listener) => {
        // One hello per write, once Google's read has what it changed.
        runtime.parts.bots.onBotsWritten(() => void google.botsWritten(listener))
        runtime.parts.bots.onBotShareHostKeyReady(listener)
        // Shares, purposes, cards, the host key and whether to hold the connection all follow
        // sharing on or off: the purposes and cards are read again (or dropped) first.
        onTeamSharingSwitched(
          () => void Promise.all([purposes.refresh(), google.refresh()]).finally(listener)
        )
        runtime.parts.events.clientEvents.on(
          (event) => {
            if (event.type === 'reposChanged' || event.type === 'automationsChanged') {
              listener()
            }
          },
          { consumesTerminalSideEffects: false }
        )
        store.onSettingsChanged?.(() => listener())
        gitHubInstallations.onChange(listener)
        purposes.onChange(listener)
        google.onChange(listener)
        webhooks.onConfirmed(listener)
      }
    }
  })
}

/** A bot thread's mute as its link keeps it. */
function threadMuteDeps(runtime: OrcaRuntimeService, store: ConnectorCloudStore): ThreadMuteDeps {
  return {
    waiting: new Map(),
    read: (key) => readThreadMute(store, key),
    write: threadMuteSaves(store),
    saving: threadMuteSaving,
    // Not known yet (no client runs): keep muting; only a cloud known to lack it lets replies on.
    mentionsKnown: (source = 'slack') =>
      runtime.parts.bots
        .getConnectorCloud()
        ?.cloudFeatures()
        ?.has(leaveThreadCloudFeature(source)) ?? true,
    queued: (key, work) =>
      runtime.parts.bots.getExternalConversationSeam()?.queued(key, work) ??
      Promise.resolve(work?.()).then(() => undefined)
  }
}
