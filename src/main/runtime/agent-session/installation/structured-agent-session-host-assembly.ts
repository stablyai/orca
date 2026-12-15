// Loaded on first host install: the host, router and every provider adapter stay out of startup.

<<<<<<< HEAD
import { writeStructuredAgentSessionTopoNote } from '../../../native-chat/agent-session-wire/structured-agent-session-topo-note'
import { readTurnEndedItems } from '../../../native-chat/agent-session-wire/structured-agent-session-turn-context'
=======
import { writeStructuredAgentSessionOrcaNote } from '../../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { subscribeTurnContextFeeds } from './structured-agent-session-turn-context-feeds'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { bindAtRestCommandContexts } from '../../../native-chat/agent-session-wire/options/at-rest-command-context'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionAdapterRouter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import {
  createStructuredAgentSessionProviderNaming,
  withProviderNaming
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-naming'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { areKeptSharedToolCallersReady } from './kept-shared-tool-callers-ready'
import { createAgentHomeSessionFileEntry } from '../../../native-chat/chat-files/agent-home-session-file-cleanup'
import {
  bindHostChatFileCleanup,
  createChatFileCleanup,
  type ChatFileCleanup
} from '../../../native-chat/chat-files/chat-file-cleanup'
import { sharedToolProcessCaller } from '../environment/shared-tool-process-callers'
import {
  createPendingWritesDrainer,
  type InstalledRuntime
} from './structured-agent-session-runtime-teardown'
import { AgentSessionRecoveryCapsule } from '../records/agent-session-recovery-capsule'
import type { OpenedAgentSessionRecordStore } from '../records/agent-session-record-store-slot'
import { installAgentSessionAttachments } from './structured-agent-session-attachment-wiring'
import {
  createStructuredAgentSessionOwnerProbe,
  createStructuredAgentSessionOwnerProbes
} from '../ownership/structured-agent-session-owner-probe'
import { installProviderRelayDurability } from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'
import { STRUCTURED_AGENT_RUNTIME_REGISTRATIONS } from './structured-agent-runtime-registrations'
import { createStructuredAgentSessionLifecycleDelivery } from '../lifecycle/structured-agent-session-lifecycle-delivery'
import { createStructuredAgentSessionDispatchFollowUps } from '../lifecycle/structured-agent-session-dispatch-followups'
import type { CatalogOwner } from '../model-catalog/structured-agent-model-catalog-wiring'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { observePRWatchCommittedRows } from '../lifecycle/pr-watch-runtime'
import { toolFreeSession } from '../../../bots/bot-look-around-policy'

export async function installOnJournal(
  deps: StructuredAgentSessionRuntimeDeps,
  { journalDatabase, store }: OpenedAgentSessionRecordStore,
  catalogOwner: CatalogOwner
): Promise<InstalledRuntime> {
  const envResolvers = catalogOwner.environment
  let host: StructuredAgentSessionHost | null = null
  let chatFileCleanup: ChatFileCleanup | null = null
  const lifecycle = createStructuredAgentSessionLifecycleDelivery({
    handle: (event) => host?.handleAdapterEvent(event),
    noteOutcomeLost: (event) => host?.eventRecovery.noteLost(event),
    logger: deps.logger,
    // An agent that publishes an observed exit only after its own close work drains it here.
    drainObservedExits: async () => {
      await Promise.all(
        registrations.map(({ adapter }) => adapter.drainObservedExits?.() ?? Promise.resolve())
      )
    }
  })
  const context: StructuredAgentAdapterContext = {
    deps,
    store,
    journalDatabase,
    environment: envResolvers,
    deliverLifecycle: lifecycle.deliver,
    followUps: createStructuredAgentSessionDispatchFollowUps({
      host: () => host,
      logger: deps.logger
    }),
    host: () => host
  }
  const registrations = STRUCTURED_AGENT_RUNTIME_REGISTRATIONS.map(
    ({ definition, createAdapter }) => ({ definition, adapter: createAdapter(context) })
  )
  const agents = new StructuredAgentRegistry(registrations)
  const adapter = new StructuredAgentSessionAdapterRouter(agents, async () => {
    await Promise.all(registrations.map((registration) => registration.adapter.closeAll()))
  })
  const providerNaming = createStructuredAgentSessionProviderNaming({
    adapter,
    logger: deps.logger
  })
  const isToolFree = (sessionId: string): boolean =>
    toolFreeSession(deps.readOnlySession?.(sessionId) ?? null)
  const nameProvider = (record: AgentSessionRecord): void => {
    if (!isToolFree(record.sessionId)) {
      void providerNaming.push(record)
    }
  }
  host = new StructuredAgentSessionHost({
    store,
    adapter,
    nameProviderConversation: (record) => {
      if (!isToolFree(record.sessionId)) {
        void providerNaming.push(record, true)
      }
    },
    agents,
    recoveryCapsule: new AgentSessionRecoveryCapsule(deps.stateDirectory),
    journalDatabase,
    claimKeyId: deps.claimKeyId,
    usageLimitAutoContinue: deps.usageLimitAutoContinue,
    ...(deps.assertQueuedMessageAllowed
      ? { assertQueuedMessageAllowed: deps.assertQueuedMessageAllowed }
      : {}),
    ...(deps.idleSweep ? { idleSweep: deps.idleSweep } : {}),
    ...(deps.idleCompaction ? { idleCompaction: deps.idleCompaction } : {}),
    probeOwner: createStructuredAgentSessionOwnerProbe(deps.hostId),
    probeOwners: createStructuredAgentSessionOwnerProbes(deps.hostId),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(deps.resolveSwitchAccountHome
      ? { resolveSwitchAccountHome: deps.resolveSwitchAccountHome }
      : {}),
    ...(deps.canSwitchAntigravityAccount
      ? { canSwitchAntigravityAccount: deps.canSwitchAntigravityAccount }
      : {}),
    logger: deps.logger,
    ...(deps.onRequestFailure ? { onRequestFailure: deps.onRequestFailure } : {}),
    ...(deps.onIdleProviderDeath ? { onIdleProviderDeath: deps.onIdleProviderDeath } : {}),
    ...(deps.onUserClosedProvider ? { onUserClosedProvider: deps.onUserClosedProvider } : {}),
    onChildEnded: (sessionId) => {
      const record = store.getRecord(sessionId)
      return record && chatFileCleanup ? chatFileCleanup.chatAgentEnded(record) : Promise.resolve()
    },
    observeCommittedRows: observePRWatchCommittedRows,
    ...(deps.onSessionStatusChanged ? { onSessionStatusChanged: deps.onSessionStatusChanged } : {}),
    ...(deps.readWorkerDockPresence ? { readWorkerDockPresence: deps.readWorkerDockPresence } : {}),
    ...(deps.sessionMembershipCurrent
      ? { sessionMembershipCurrent: deps.sessionMembershipCurrent }
      : {}),
    ...(deps.statusSink ? { statusSink: deps.statusSink } : {}),
    ...(deps.conversationNaming
      ? { conversationNaming: withProviderNaming(deps.conversationNaming, nameProvider) }
      : {}),
    ...(deps.turnContext ? { turnContext: deps.turnContext } : {}),
    ...(deps.hasOpenDispatch ? { hasOpenDispatch: deps.hasOpenDispatch } : {}),
    ...(deps.autoVersionFallback ? { autoVersionFallback: deps.autoVersionFallback } : {}),
    ...(deps.quietTurnEnd ? { quietTurnEnd: deps.quietTurnEnd } : {}),
    ...(deps.isBotHome ? { isBotHome: deps.isBotHome } : {}),
    ...(deps.teammateListsChat ? { teammateListsChat: deps.teammateListsChat } : {}),
    ...(deps.queuedAgentMessageOwed ? { queuedAgentMessageOwed: deps.queuedAgentMessageOwed } : {}),
    ...(deps.startupLimits ? { startupLimits: deps.startupLimits } : {}),
    ...(deps.onSessionTabHidden ? { onSessionTabHidden: deps.onSessionTabHidden } : {}),
    ...(deps.onMessageAdmitted ? { onMessageAdmitted: deps.onMessageAdmitted } : {}),
    ...(deps.onPermissionPicked ? { onPermissionPicked: deps.onPermissionPicked } : {}),
    ...(deps.launchAccountHome ? { launchAccountHome: deps.launchAccountHome } : {}),
    ...(deps.launchTools ? { launchTools: deps.launchTools } : {}),
    toolFreeSession: isToolFree,
    ...(deps.assertNoTerminalWriter ? { assertNoTerminalWriter: deps.assertNoTerminalWriter } : {}),
    ...(catalogOwner.modelCatalog ? { modelCatalog: catalogOwner.modelCatalog } : {})
  })
  // Relayed output is acked once the writes covering it landed; streamed text is flushed only on
  // ask. A forced ack (the daemon's ask, a hand-off) saves all streamed text, deferrable included.
  installProviderRelayDurability((sessionId, force) =>
    force ? host.flushStreamedEvents(sessionId) : host.flushStreamedEvents(sessionId, true)
  )
  // A kept shared agent reads which chats' runs it still carries.
  installProviderRelayRecords({
    get: store.getRecord,
    list: store.listRecords,
    endPooledRunPart: (sessionId, workload) =>
      store.updateRecord(sessionId, { kind: 'pooled-run-part-ended', workload })
  })
  if (deps.attentionDelivery) {
    const installed = host
    const delivery = deps.attentionDelivery
    installed.subscribeTurnCompletions({
      id: 'host-attention-delivery',
      includePrompts: true,
      emit: (event) => {
        if (event.type === 'end') {
          return
        }
        const sessionId =
          event.type === 'prompt' ? event.prompt.sessionId : event.completion.sessionId
        delivery.deliver(event, installed.readStatusSummary(sessionId))
      },
      onState: delivery.reconcile
    })
  }
<<<<<<< HEAD
  const turnEnded = deps.turnContext?.turnEnded
  if (turnEnded) {
    const installed = host
    installed.subscribeTurnCompletions({
      id: 'host-turn-context',
      emit: (event) => {
        if (event.type === 'completion') {
          const { sessionId, turnId, outcome } = event.completion
          turnEnded(
            sessionId,
            turnId,
            async (since) =>
              readTurnEndedItems(await installed.journalReads(sessionId), turnId, since),
            (clientMessageId, body) =>
              writeStructuredAgentSessionTopoNote(installed, sessionId, clientMessageId, body),
            { outcome }
          )
        }
      }
    })
  }
  const turnReplied = deps.turnContext?.turnReplied
  if (turnReplied) {
    // Held ends too: a reply is final when its turn ends, even if a later turn supersedes it before its work finishes.
    host.subscribeTurnCompletions({
      id: 'host-turn-replied',
      includeHeld: true,
      emit: (event) => {
        if (event.type === 'completion') {
          turnReplied(event.completion.sessionId, event.completion.turnId)
        }
      }
    })
  }
=======
  const turnContextHost = host
  subscribeTurnContextFeeds(turnContextHost, deps.turnContext, (sessionId, clientMessageId, body) =>
    writeStructuredAgentSessionOrcaNote(turnContextHost, sessionId, clientMessageId, body)
  )
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  let turnAttention:
    | ReturnType<NonNullable<StructuredAgentSessionRuntimeDeps['createTurnAttention']>>
    | undefined
  let stopTurnAttention: (() => void) | undefined
  let stopChatFileSweep: (() => void) | undefined
  let stopCommands: (() => void) | undefined
  let detachCatalog: (() => void) | undefined
  try {
    turnAttention = deps.createTurnAttention?.()
    if (turnAttention) {
      const installed = host
      const onTurnAttention = turnAttention.onTurnAttention
      stopTurnAttention = installed.subscribeTurnCompletions({
        id: 'host-turn-attention',
        includePrompts: true,
        emit: (event) => onTurnAttention(event, installed.readStatusSummary)
      })
    }
    installAgentSessionAttachments({
      stateDirectory: deps.stateDirectory,
      store,
      journalDatabase,
      retainedUploadIds: deps.owedItemAttachmentUploads
        ? (root) => deps.owedItemAttachmentUploads!(deps.stateDirectory, root)
        : undefined,
      logger: deps.logger
    })
    const installedHost = host
    chatFileCleanup = createChatFileCleanup({
      stateDirectory: deps.stateDirectory,
      listHeldSessionIds: () => (store.readOnly ? null : store.listHeldSessionIds()),
      listRecords: () => (store.readOnly ? null : store.listRecords()),
      getRecord: (sessionId) => store.getRecord(sessionId),
      hasLiveChild: (sessionId) => installedHost.agentRunning(sessionId),
      serialize: (sessionId, task) => installedHost.serialize(sessionId, task),
      reconcileRestartLeases: () => installedHost.reconcileRestartLeases(),
      deleteSessionCheckpoints: (sessionId) => installedHost.deleteSessionCheckpoints(sessionId),
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: deps.stateDirectory,
          listRecords: () => (store.readOnly ? null : store.listRecords()),
          isTokenLive: (token) => sharedToolProcessCaller(token) !== null,
          isCallerSetReady: areKeptSharedToolCallersReady
        })
      ],
      logger: deps.logger
    })
    bindHostChatFileCleanup(installedHost, chatFileCleanup)
    stopChatFileSweep = chatFileCleanup.start()
    stopCommands = bindAtRestCommandContexts(
      registrations.map(({ adapter }) => adapter.atRestCommands)
    )
    detachCatalog = catalogOwner.attach({ store, host })
    void host.deps.modelCatalog?.prewarm()
    setStructuredAgentSessionHost(host)
    turnAttention?.start()
  } catch (error) {
    turnAttention?.stop()
    stopTurnAttention?.()
    detachCatalog?.()
    stopCommands?.()
    stopChatFileSweep?.()
    await providerNaming.stop()
    throw error
  }
  return {
    host,
    adapter,
    journalDatabase,
    waitForRecovery: lifecycle.drain,
    drainPendingWrites: createPendingWritesDrainer(
      registrations.map(({ adapter }) => adapter),
      store,
      deps.logger
    ),
    stopBackgroundWork: () => {
      turnAttention?.stop()
      stopTurnAttention?.()
      const namingStopped = providerNaming.stop()
      detachCatalog?.()
      stopCommands?.()
      stopChatFileSweep?.()
      return namingStopped
    }
  }
}
