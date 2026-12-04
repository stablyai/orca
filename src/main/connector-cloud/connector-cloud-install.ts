import {
  CONNECTOR_CLOUD_MENTIONED_FEATURE,
  CONNECTOR_REPLIES_STOP_COVERED_FEATURE
} from '../../shared/connector-cloud-features'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import { isBotPrWatchAutomationId } from '../bots/bot-pr-watch-triggers'
import type { BotPrWatchRuntime } from '../bots/bot-pr-watch-runtime'
import { installConnectorStopCoverage } from '../native-chat/agent-session-journal/connector-replies/journal-connector-stop-coverage'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { ConnectorCloud } from './connector-cloud'
import { resolveConnectorOrigin } from './connector-origin'
import type { ConnectorGitHubInstallations } from './connector-github-installations'
import type { ConnectorRuntimeKind } from './connector-machine'
import { connectorBots, type ConnectorPlacesStore } from './connector-places'
import { connectorAccount, desktopConnectorTokenMint } from './connector-token-mint'
import { connectorTriggers, runTriggerDelivery } from './connector-triggers'
import { hostNeedsConnector } from './connector-connection-need'
import type { WebhookHostService } from '../webhooks/webhook-host-service'
import { botPlaceMigrationOnHello } from '../automations/bot-automation-ref-migration'
import { turnAutomations } from './connector-turn-automations'
import { eventRun, takingAutomation } from '../automations/automation-trigger-runs'
import { BotPrWaker } from '../bots/bot-pr-events'
import { cancelConnectorConnectsForAccountChange } from './connector-connect'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { handleThreadMute, type ThreadMuteDeps } from './connector-thread-mute'
import { threadMuteSaves, threadMuteSaving } from './connector-thread-mute-saves'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'

// A slow GitHub read holds the first hello only this long; a later answer still says a new one.
const FIRST_GITHUB_ANSWER_WAIT_MS = 3_000

export type ConnectorCloudStore = ConnectorPlacesStore &
  ExternalConversationLinkStore &
  Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged' | 'flushPendingOrThrowAsync'> &
  Required<Pick<RuntimeStore, 'listAutomations' | 'listAutomationRuns'>>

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
  prWatch?: Pick<
    BotPrWatchRuntime,
    'triggers' | 'handleTriggerDelivery' | 'onTriggersChanged' | 'onHelloAnswered'
  >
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
  prWatch
}: ConnectorCloudHost): ConnectorCloud | null {
  const auth = getOrcaCloudAuthConfig()
  if (!auth.configured) {
    return null
  }
  const environment = getAppEnvironment()
  installConnectorStopCoverage(
    () =>
      runtime.getConnectorCloud()?.cloudFeatures()?.has(CONNECTOR_REPLIES_STOP_COVERED_FEATURE) ===
      true
  )
  const migratePlaces = botPlaceMigrationOnHello(
    {
      list: () => store.listAutomations(),
      update: (id, patch, unchangedSince) => runtime.updateAutomation(id, patch, { unchangedSince })
    },
    () => runtime.getConnectorCloud()?.refResolver() ?? null
  )
  const prWaker = new BotPrWaker({
    record: runtime.botWork,
    now: Date.now,
    send: (address, deliveryId, message) => {
      const seam = runtime.getExternalConversationSeam()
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
          ? await chat.conversation(worker.chatSessionId).then(
              (session) => session.journal.reads.lastActivityAt(),
              () => 0
            )
          : 0
      return {
        working: worker.state === 'working',
        lastActiveAt: lastWrite > 0 ? lastWrite : worker.settledAt
      }
    }
  })
  // Batches held when Orca last quit go out when due.
  prWaker.resume()
  const allTriggers = () => {
    const userTriggers = connectorTriggers(store.listAutomations(), (hookId) =>
      webhooks.pausing(hookId)
    )
    if (!prWatch) {
      return userTriggers
    }
    const remaining = Math.max(0, CONNECTOR_CLIENT_LIMITS.maxHelloTriggers - userTriggers.length)
    return [...userTriggers, ...prWatch.triggers(remaining)]
  }
  const muteDeps = threadMuteDeps(runtime, store)
  return new ConnectorCloud({
    userDataPath,
    origin: resolveConnectorOrigin(process.env, environment.isPackaged()),
    isFenced,
    account: () => connectorAccount(userDataPath),
    mintFor: (account) => desktopConnectorTokenMint(auth.config, userDataPath, account),
    onStatusChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] }),
    onAccountSwitched: cancelConnectorConnectsForAccountChange,
    replyJournal: () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null,
    botItemNumbers: () => runtime.botItems.numbers.known(),
    machine: {
      runtime: kind,
      orcaVersion: environment.getVersion(),
      hostName: () => runtime.readMachineName(),
      seam: () => runtime.getExternalConversationSeam(),
      resetConversations: () => runtime.getExternalConversationSeam()?.resetAccount(),
      conversationHost: () => runtimeConversationHost(runtime),
      bots: () =>
        connectorBots(
          store,
          runtime.bots.enabled(),
          // Asks the cloud only for an account with a bot on GitHub.
          (store.getBots?.() ?? []).some((bot) => bot.github) ? gitHubInstallations.ids() : [],
          runtime.getConnectorCloud()?.cloudFeatures() ?? null
        ),
      beforeFirstHello: async () => {
        await Promise.all([
          runtime.machineNameReady(),
          (store.getBots?.() ?? []).some((bot) => bot.github)
            ? gitHubInstallations.firstAnswer(FIRST_GITHUB_ANSWER_WAIT_MS)
            : undefined
        ])
      },
      triggers: () => allTriggers(),
      runTrigger: (delivery) =>
        prWatch && isBotPrWatchAutomationId(delivery.automationId)
          ? prWatch.handleTriggerDelivery(delivery)
          : runTriggerDelivery(
              {
                automations: store.listAutomations(),
                bots: store.getBots?.() ?? [],
                webhook: (call, event) => webhooks.receive(call, event),
                run: (id, event) => runtime.runAutomationForEvent(id, event)
              },
              delivery
            ),
      turnAutomations: (entries) =>
        turnAutomations(store.listAutomations(), store.getBots?.() ?? [], entries, {
          takes: (id, event) =>
            takingAutomation(store, id, event) !== null && !eventRun(store, id, event),
          run: (id, event, inTurn) => runtime.runAutomationForEvent(id, event, inTurn)
        }),
      // Connectors off: no seam, so no bot thread to mute.
      threadMute: (delivery, record, carriedBefore) =>
        runtime.getExternalConversationSeam()
          ? handleThreadMute(muteDeps, delivery, record, carriedBefore)
          : null,
      webhookNotice: async (delivery) => webhooks.notice(delivery),
      prEvent: (delivery) => prWaker.handle(delivery.deliveryId, delivery.event),
      helloAnswered: (answer) => {
        webhooks.helloAnswered(answer)
        migratePlaces()
        prWatch?.onHelloAnswered()
      },
      wantsConnection: () => hostNeedsConnector(store.getBots?.() ?? [], allTriggers()),
      onHelloInputsChanged: (listener) => {
        runtime.onBotsWritten(listener)
        runtime.onClientEvent(
          (event) => {
            if (event.type === 'reposChanged' || event.type === 'automationsChanged') {
              listener()
            }
          },
          { consumesTerminalSideEffects: false }
        )
        store.onSettingsChanged?.(() => listener())
        gitHubInstallations.onChange(listener)
        webhooks.onConfirmed(listener)
        prWatch?.onTriggersChanged(listener)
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
    mentionsKnown: () =>
      runtime.getConnectorCloud()?.cloudFeatures()?.has(CONNECTOR_CLOUD_MENTIONED_FEATURE) ?? true,
    queued: (key, work) =>
      runtime.getExternalConversationSeam()?.queued(key, work) ??
      Promise.resolve(work?.()).then(() => undefined)
  }
}
