import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { watchEmptyChatRows } from './structured-agent-session-empty-chat-rows'
import { structuredQuestionStatusObserver } from './structured-agent-session-question-status-observer'
import { pruneSharedCodexProofs } from '../../../codex/app-server/shared-servers/codex-shared-server-pool'
import { createOpenClaudeConversationEntry } from '../../../claude/transcripts/claude-open-chat-retention'
// Loaded on first host install: the host, router and every provider adapter stay out of startup.

import { writeStructuredAgentSessionOrcaNote } from '../../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { subscribeTurnContextFeeds } from './structured-agent-session-turn-context-feeds'
import { subscribeAccountRecoveryFeed } from './account-recovery-turn-feed'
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
import { AgentSessionRecoveryCapsule } from '../records/recovery/agent-session-recovery-capsule'
import type { OpenedAgentSessionRecordStore } from '../records/agent-session-record-store-slot'
import { installAgentSessionAttachments } from './structured-agent-session-attachment-wiring'
import {
  createStructuredAgentSessionOwnerProbe,
  createStructuredAgentSessionOwnerProbes
} from '../ownership/structured-agent-session-owner-probe'
import { installProviderRelayDurability } from '../../../provider-relay/app-provider-relays'
import { readProviderDetachedJobs } from '../../../provider-process/provider-detached-jobs'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'
import {
  createCustomAcpRuntimeRegistration,
  STRUCTURED_AGENT_RUNTIME_REGISTRATIONS
} from './structured-agent-runtime-registrations'
import {
  customAcpRegistryEntries,
  onCustomAcpAgentsChanged
} from '../../../acp/launch/custom-acp-launch-registry'
import { createStructuredAgentSessionLifecycleDelivery } from '../lifecycle/structured-agent-session-lifecycle-delivery'
import { createStructuredAgentSessionDispatchFollowUps } from '../lifecycle/structured-agent-session-dispatch-followups'
import type { CatalogOwner } from '../model-catalog/structured-agent-model-catalog-wiring'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { observePRWatchCommittedRows } from '../lifecycle/pr-watch-runtime'
import { wslMovedChatCheckpointFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { createHostSidecarPromptSuggestions } from '../../../native-chat/prompt-suggestions/structured-prompt-suggestion-host-factory'

type StructuredAdapterInstance = ReturnType<
  (typeof STRUCTURED_AGENT_RUNTIME_REGISTRATIONS)[number]['createAdapter']
>

function createDynamicCustomAcpAdapterPool(
  agents: StructuredAgentRegistry,
  context: StructuredAgentAdapterContext
) {
  const entries = new Map<
    string,
    {
      signature: string
      launchSignature: string
      adapter: StructuredAdapterInstance
      unbindCommands?: () => void
    }
  >()
  // Keep replaced or removed adapters alive until host shutdown so in-flight turns finish cleanly.
  const retired = new Set<StructuredAdapterInstance>()
  const retireAdapter = (adapter: StructuredAdapterInstance): void => {
    retired.add(adapter)
    void adapter.atRestCommands?.closeAll?.().catch(() => {})
  }
  const sync = (bindCommands: boolean): void => {
    const nextEntries = customAcpRegistryEntries()
    const nextIds = new Set(nextEntries.map((entry) => entry.config.id))
    for (const [agent, existing] of entries.entries()) {
      if (!nextIds.has(agent)) {
        existing.unbindCommands?.()
        agents.deleteDynamic(agent)
        entries.delete(agent)
        retireAdapter(existing.adapter)
      }
    }
    for (const entry of nextEntries) {
      const existing = entries.get(entry.config.id)
      if (existing && existing.signature === entry.signature) {
        continue
      }
      const runtimeRegistration = createCustomAcpRuntimeRegistration(entry.spec)
      if (existing && existing.launchSignature === entry.launchSignature) {
        agents.setDynamic({ definition: runtimeRegistration.definition, adapter: existing.adapter })
        existing.signature = entry.signature
        continue
      }
      if (existing) {
        existing.unbindCommands?.()
        retireAdapter(existing.adapter)
      }
      const createdAdapter = runtimeRegistration.createAdapter(context)
      agents.setDynamic({ definition: runtimeRegistration.definition, adapter: createdAdapter })
      entries.set(entry.config.id, {
        signature: entry.signature,
        launchSignature: entry.launchSignature,
        adapter: createdAdapter,
        ...(bindCommands
          ? { unbindCommands: bindAtRestCommandContexts([createdAdapter.atRestCommands]) }
          : {})
      })
    }
  }
  return {
    sync,
    activeAdapters: (): StructuredAdapterInstance[] => [...entries.values()].map((e) => e.adapter),
    retiredAdapters: (): StructuredAdapterInstance[] => [...retired],
    adapters: (): StructuredAdapterInstance[] => [
      ...[...entries.values()].map((e) => e.adapter),
      ...retired
    ],
    unbindAllCommands: (): void => {
      for (const entry of entries.values()) {
        entry.unbindCommands?.()
      }
    }
  }
}

export async function installOnJournal(
  deps: StructuredAgentSessionRuntimeDeps,
  { journalDatabase, store }: OpenedAgentSessionRecordStore,
  catalogOwner: CatalogOwner
): Promise<InstalledRuntime> {
  let host: StructuredAgentSessionHost | null = null
  let chatFileCleanup: ChatFileCleanup | null = null
  const lifecycle = createStructuredAgentSessionLifecycleDelivery({
    handle: (event) => host?.handleAdapterEvent(event),
    noteOutcomeLost: (event) => host?.eventRecovery.noteLost(event),
    logger: deps.logger,
    // An agent that publishes an observed exit only after its own close work drains it here.
    drainObservedExits: async () => {
      await Promise.all([
        ...registrations.map(({ adapter }) => adapter.drainObservedExits?.() ?? Promise.resolve()),
        ...dynamicAgents.adapters().map((item) => item.drainObservedExits?.() ?? Promise.resolve())
      ])
    }
  })
  const context: StructuredAgentAdapterContext = {
    deps,
    store,
    journalDatabase,
    environment: catalogOwner.environment,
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
  const dynamicAgents = createDynamicCustomAcpAdapterPool(agents, context)
  dynamicAgents.sync(false)
  const adapter = new StructuredAgentSessionAdapterRouter(
    agents,
    async () => {
      await Promise.all([
        ...registrations.map((registration) => registration.adapter.closeAll()),
        ...dynamicAgents.adapters().map((item) => item.closeAll())
      ])
    },
    () => dynamicAgents.retiredAdapters()
  )
  const providerNaming = createStructuredAgentSessionProviderNaming({
    adapter,
    store,
    logger: deps.logger
  })
  const isReadOnly = (sessionId: string): boolean =>
    (deps.readOnlySession?.(sessionId) ?? null) !== null
  const nameProvider = (record: AgentSessionRecord, inheritance = false): void => {
    if (!isReadOnly(record.sessionId)) {
      void providerNaming.push(record, inheritance)
    }
  }
  host = new StructuredAgentSessionHost({
    store,
    adapter,
    sidecarPromptSuggestions: createHostSidecarPromptSuggestions(deps, store, adapter, () => host),
    nameProviderConversation: (record) => nameProvider(record, true),
    agents,
    recoveryCapsule: new AgentSessionRecoveryCapsule(deps.stateDirectory),
    journalDatabase,
    claimKeyId: deps.claimKeyId,
    usageLimitAutoContinue: deps.usageLimitAutoContinue,
    ...(deps.assertQueuedMessageAllowed
      ? { assertQueuedMessageAllowed: deps.assertQueuedMessageAllowed }
      : {}),
    ...(deps.chatPaused ? { chatPaused: deps.chatPaused } : {}),
    ...(deps.restartContinued ? { restartContinued: deps.restartContinued } : {}),
    ...(deps.idleSweep ? { idleSweep: deps.idleSweep } : {}),
    ...(deps.idleCompaction ? { idleCompaction: deps.idleCompaction } : {}),
    probeOwner: createStructuredAgentSessionOwnerProbe(deps.hostId),
    probeOwners: createStructuredAgentSessionOwnerProbes(deps.hostId),
    launchArgsSetEffort: async (agent) => {
      const args = await deps.resolveLaunchArgs(agent)
      const effort = getAgentSessionOptionLaunchCatalog(agent)?.unknownModelOptions?.find(
        (option) => option.id === 'effort'
      )
      return effort?.apply.removeAgentArgs?.(args).length !== args.length
    },
    resolveLaunchEnv: (provider) => context.environment.resolveAgentEnvironment(provider),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    checkpointFolder: wslMovedChatCheckpointFolder,
    ...(deps.createWorkspacePathResolver
      ? { createWorkspacePathResolver: deps.createWorkspacePathResolver }
      : {}),
    ...(deps.isWorkspaceGone ? { isWorkspaceGone: deps.isWorkspaceGone } : {}),
    openCodeProfileStatus: deps.openCodeProfileStatus,
    ...(deps.resolveSwitchAccountHome
      ? { resolveSwitchAccountHome: deps.resolveSwitchAccountHome }
      : {}),
    ...(deps.canSwitchAntigravityAccount
      ? { canSwitchAntigravityAccount: deps.canSwitchAntigravityAccount }
      : {}),
    logger: deps.logger,
    ...(deps.onRequestFailure ? { onRequestFailure: deps.onRequestFailure } : {}),
    onKeptAgentGone: deps.onKeptAgentGone,
    ...(deps.onIdleProviderDeath ? { onIdleProviderDeath: deps.onIdleProviderDeath } : {}),
    ...(deps.onUserClosedProvider ? { onUserClosedProvider: deps.onUserClosedProvider } : {}),
    ...(deps.onProviderSwitched ? { onProviderSwitched: deps.onProviderSwitched } : {}),
    ...(deps.onContextCleared ? { onContextCleared: deps.onContextCleared } : {}),
    resolveDefaultTargetSelection: deps.resolveDefaultTargetSelection,
    ...(deps.configuredPermissionMode
      ? { configuredPermissionMode: deps.configuredPermissionMode }
      : {}),
    onChildEnded: (sessionId) => {
      const record = store.getRecord(sessionId)
      return record && chatFileCleanup ? chatFileCleanup.chatAgentEnded(record) : Promise.resolve()
    },
    observeCommittedRows: observePRWatchCommittedRows,
    onSessionStatusChanged: structuredQuestionStatusObserver(deps, store),
    onSessionAtRest: deps.onSessionAtRest,
    readDetachedJobs: readProviderDetachedJobs,
    bindWorkerRuntime: deps.bindWorkerRuntime,
    ...(deps.readWorkerDockPresence ? { readWorkerDockPresence: deps.readWorkerDockPresence } : {}),
    sessionMembershipCurrent: deps.sessionMembershipCurrent,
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
    isReadOnlySession: isReadOnly,
    ephemeralSession: isReadOnly,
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
      store.updateRecord(sessionId, { kind: 'pooled-run-part-ended', workload }),
    noteRunIdleStopped: (sessionId, instance, relayId) =>
      store.updateRecord(sessionId, { kind: 'run-idle-stopped', instance, relayId }),
    holdsUnreadable: () => store.listHeldSessionIds().some(store.isSessionUnreadable)
  })
  const stopTabs = watchEmptyChatRows(host, deps)
  const stopCodexProofPruning = store.onRecordsChanged(pruneSharedCodexProofs)
  if (deps.attentionDelivery) {
    const installed = host
    const delivery = deps.attentionDelivery
    installed.subscribeTurnCompletions({
      id: 'host-attention-delivery',
      userNotifications: true,
      includePrompts: true,
      emit: (event) => {
        if (event.type === 'end') {
          return
        }
        const sessionId =
          event.type === 'prompt' ? event.prompt.sessionId : event.completion.sessionId
        delivery.deliver(event, installed.readStatusSummary(sessionId))
      },
      onState: delivery.reconcile,
      onClosed: delivery.forget
    })
  }
  const turnContextHost = host
  subscribeTurnContextFeeds(
    turnContextHost,
    deps.turnContext,
    (sessionId, clientMessageId, body) =>
      writeStructuredAgentSessionOrcaNote(turnContextHost, sessionId, clientMessageId, body),
    (sessionId, keys) =>
      void store.updateRecord(sessionId, { kind: 'bot-context-keys', keys }).catch(() => {})
  )
  let turnAttention:
    | ReturnType<NonNullable<StructuredAgentSessionRuntimeDeps['createTurnAttention']>>
    | undefined
  let stopAccountRecovery: (() => void) | undefined
  let stopTurnAttention: (() => void) | undefined
  let stopLifecycleEvents: (() => void) | undefined
  let stopChatFileSweep: (() => void) | undefined
  let stopCommands: (() => void) | undefined
  let stopCustomAcpSync: (() => void) | undefined
  let detachCatalog: (() => void) | undefined
  const stopOwnedWork = (): Promise<void> => {
    stopAccountRecovery?.()
    stopTabs?.()
    stopCodexProofPruning()
    turnAttention?.stop()
    stopTurnAttention?.()
    stopLifecycleEvents?.()
    const namingStopped = providerNaming.stop()
    detachCatalog?.()
    stopCustomAcpSync?.()
    stopCommands?.()
    dynamicAgents.unbindAllCommands()
    stopChatFileSweep?.()
    deps.turnContext?.dispose?.()
    deps.attentionDelivery?.clear()
    host?.deps.sidecarPromptSuggestions?.dispose()
    return namingStopped
  }
  try {
    stopAccountRecovery = subscribeAccountRecoveryFeed(
      host,
      store,
      deps.usageLimitAutoContinue?.noteTurnSucceeded,
      deps.usageLimitAutoContinue?.subscribeFallbackCooldownUsageRecovery
    )
    turnAttention = deps.createTurnAttention?.()
    if (turnAttention) {
      const installed = host
      const onTurnAttention = turnAttention.onTurnAttention
      stopTurnAttention = installed.subscribeTurnCompletions({
        id: 'host-turn-attention',
        routeWorkerPrompt: (event) => onTurnAttention(event, installed.readStatusSummary),
        includePrompts: true,
        includeRaisedTogether: true,
        emit: (event) => onTurnAttention(event, installed.readStatusSummary)
      })
    }
    if (deps.onStructuredTurnLifecycle) {
      const installed = host
      const onLifecycle = deps.onStructuredTurnLifecycle
      stopLifecycleEvents = installed.subscribeTurnCompletions({
        id: 'host-agent-lifecycle',
        includePrompts: true,
        includeRaisedTogether: true,
        emit: (event) => {
          if (event.type === 'end') {
            return
          }
          const sessionId =
            event.type === 'prompt' ? event.prompt.sessionId : event.completion.sessionId
          onLifecycle(event, installed.readStatusSummary(sessionId) ?? null)
        }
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
      hasLiveChild: (sessionId) => installedHost.reads.agentRunning(sessionId),
      serialize: (sessionId, task) => installedHost.serialize(sessionId, task),
      reconcileRestartLeases: () => installedHost.reconcileRestartLeases(),
      deleteSessionCheckpoints: (sessionId) => installedHost.deleteSessionCheckpoints(sessionId),
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: deps.stateDirectory,
          listRecords: () => (store.readOnly ? null : store.listRecords()),
          isTokenLive: (token) => sharedToolProcessCaller(token) !== null,
          isCallerSetReady: areKeptSharedToolCallersReady
        }),
        createOpenClaudeConversationEntry(store)
      ],
      logger: deps.logger
    })
    bindHostChatFileCleanup(installedHost, chatFileCleanup)
    stopChatFileSweep = chatFileCleanup.start()
    stopCommands = bindAtRestCommandContexts([
      ...registrations.map(({ adapter }) => adapter.atRestCommands),
      ...dynamicAgents.activeAdapters().map((item) => item.atRestCommands)
    ])
    stopCustomAcpSync = onCustomAcpAgentsChanged(() => dynamicAgents.sync(true))
    detachCatalog = catalogOwner.attach({ store, host })
    void host.deps.modelCatalog?.prewarm()
    setStructuredAgentSessionHost(host)
    turnAttention?.start()
  } catch (error) {
    await stopOwnedWork()
    throw error
  }
  return {
    host,
    adapter,
    journalDatabase,
    waitForRecovery: lifecycle.drain,
    drainPendingWrites: createPendingWritesDrainer(
      () => [...registrations.map(({ adapter }) => adapter), ...dynamicAgents.adapters()],
      store,
      deps.logger
    ),
    stopBackgroundWork: stopOwnedWork
  }
}
