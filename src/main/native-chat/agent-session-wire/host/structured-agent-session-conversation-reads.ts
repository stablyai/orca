import type { StructuredAgentSessionIdleSweep } from '../termination/structured-agent-session-idle-sweep'
import { optionCatalogAgent } from '../../../../shared/agent-session/options/option-catalog-agent'
import { agentSessionLeaseOwnerVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { holdStructuredMailSources } from '../observations/structured-agent-session-mail-sources'
import {
  createStructuredAgentSessionCatalogReads,
  structuredAgentSessionCatalogScopeOwned
} from '../options/structured-agent-session-catalog-reads'
import { revealStructuredAgentSession } from './structured-agent-session-reveal'
import { scheduleOpenStructuredAgentSessionAtRestHistory } from './structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import type { AgentSessionSubscribeInput } from '../publication/subscribers/agent-session-subscribe-input'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAttentionRead } from '../../../../shared/agent-session/view/agent-session-attention'
import * as providerSupport from '../providers/structured-agent-session-provider-support'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'
import {
  readAgentJournalPage,
  type AgentReadJournalPage
} from '../publication/history/agent-read-journal-page'
import {
  queuedSendAnswer,
  structuredSendAnswer
} from '../delivery/structured-agent-session-queued-send-answer'
import type { StructuredAgentSessionHostRuntimeState } from './structured-agent-session-host-runtime-state'
import type { JournalMailAttempt } from '../../agent-session-journal/submissions/journal-mail-observation'
import {
  quitKeepsStartingStructuredAgent,
  quitKeepsStructuredAgent
} from '../termination/structured-agent-session-quit-keeps-agent'
import { agentSessionRecordShownName } from '../../../runtime/agent-session/records/agent-session-record-shown-name'
import type { AgentSessionInfoSummary } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { RemoteServerUpdateStoppedChat } from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { readStructuredAgentSessionInfoSummary } from '../options/structured-agent-session-effective-options'

type ReadContext = {
  deps: StructuredAgentSessionHostDeps
  sessions: Map<string, StructuredAgentSessionHostSession> &
    Pick<StructuredAgentSessionConversations, 'observeConversationPublications'>
  serialize: <T>(id: string, task: () => Promise<T>) => Promise<T>
  seal: (id: string) => void
  clientDelivery: Pick<
    StructuredAgentSessionClientDelivery,
    'readCommandsSettled' | 'subscribers' | 'readChildWork' | 'backgroundWork' | 'childWorkOpen'
  >
  conversationDelivery: { keptOpens: { shown: (id: string) => void } }
  conversation: (id: string) => Promise<StructuredAgentSessionHostSession>
  publishStatus: (id: string) => void
  retireIdleChild?: StructuredAgentSessionIdleSweep['retireIdleChild']
  whenPersistedContextUsageReady?: () => Promise<void>
  runtimeState: Pick<
    StructuredAgentSessionHostRuntimeState,
    'startFlights' | 'currentEventSink' | 'hasDeliveryWork' | 'acquireAborts' | 'hasPendingIngress'
  >
}

function readSessionInfoSnapshot(
  ctx: Pick<ReadContext, 'deps' | 'sessions' | 'clientDelivery'>,
  sessionId: string
): AgentSessionInfoSummary | null {
  const record = ctx.deps.store.getConversation(sessionId)
  const child = ctx.sessions.get(sessionId)?.child
  const contextFacts = ctx.clientDelivery.subscribers.contextUsage.latestMerged(sessionId)
  if (!record && !child && !contextFacts) {
    return null
  }
  return readStructuredAgentSessionInfoSummary({ record, child, contextFacts })
}

async function readAgentConversationPage(
  ctx: ReadContext,
  sessionId: string,
  limit: number
): Promise<AgentReadJournalPage> {
  const journal = (await ctx.conversation(sessionId)).journal
  const { deps, sessions, runtimeState, clientDelivery } = ctx
  const work = await hostStructuredAgentSessionCurrentWork(
    { store: deps.store, sessions },
    sessionId
  )
  const actionable = work ? new Set(work.actionablePromptIds()) : null
  const page = await readAgentJournalPage(
    journal,
    { sessionId, limit },
    (itemId) => actionable?.has(itemId) ?? true,
    (readers) => runtimeState.currentEventSink(sessionId)?.liveText(readers) ?? []
  )
  const contextUsageDelivery = clientDelivery.subscribers.contextUsage
  const revisionBeforeRead = contextUsageDelivery.persistedRevision(sessionId)
  const persistedUsage = (await journal.reads.optionsContext(true)).contextUsage ?? null
  const stored = contextUsageDelivery.rememberPersisted(
    sessionId,
    persistedUsage,
    revisionBeforeRead
  )
  const record = deps.store.getRecord(sessionId)
  const session = sessions.get(sessionId)
  const sessionInfo = readStructuredAgentSessionInfoSummary({
    record: record ?? deps.store.getConversation(sessionId),
    child: session?.child,
    contextFacts: stored
      ? contextUsageDelivery.latestMerged(sessionId, persistedUsage)
      : contextUsageDelivery.latestMerged(sessionId)
  })
  // A dead owner cannot be working; a completion the snapshot proved stays proved.
  if (
    page.state === 'working' &&
    record &&
    (agentSessionLeaseOwnerVerdict(record.lease) === 'exited' ||
      (!session?.child && session?.lastEndedChild?.rootGone))
  ) {
    const { state: _state, ...content } = page
    return { ...content, session: sessionInfo }
  }
  return { ...page, session: sessionInfo }
}

/** Readers share the conversation owner; inventory never founds a journal or prepares a provider. */
export function createStructuredAgentSessionConversationReads(context: () => ReadContext) {
  const readModelCatalog = createStructuredAgentSessionCatalogReads(() => ({
    deps: context().deps,
    serialize: context().serialize,
    scopeOwned: async (params) => {
      const record = params.sessionId
        ? context().deps.store.getConversation(params.sessionId)
        : undefined
      if (
        record &&
        (record.provider !== params.agent ||
          !providerSupport.agentDrivesSession(context().deps.agents, record))
      ) {
        return null
      }
      if (!record) {
        return null
      }
      if (!context().deps.store.getRecord(record.sessionId)) {
        return structuredAgentSessionCatalogScopeOwned(context().deps, params, undefined)
      }
      return structuredAgentSessionCatalogScopeOwned(
        context().deps,
        params,
        context().sessions.get(record.sessionId)
      )
    }
  }))
  // Opening returns the saved journal; external history catches up afterward.
  const atRestHistory = scheduleOpenStructuredAgentSessionAtRestHistory(context, (id) =>
    context().conversationDelivery.keptOpens.shown(id)
  )
  const openForReveal = async (sessionId: string): Promise<StructuredAgentSessionHostSession> => {
    const opened = await context().conversation(sessionId)
    atRestHistory.request(sessionId)
    return opened
  }
  const journalOf = async (id: string) => (await context().conversation(id)).journal
  const liveCodex = (id: string) => {
    const { deps, sessions } = context()
    const child = sessions.get(id)?.child
    const live =
      child &&
      deps.adapter.captureMessageSteeringInputs?.({
        sessionId: id,
        fence: child.fence,
        acquisitionGeneration: child.generation
      })
    return live?.kind === 'codex' ? live : undefined
  }
  return {
    sessionInfoSnapshot: (sessionId: string) => readSessionInfoSnapshot(context(), sessionId),
    whenPersistedContextUsageReady: () =>
      context().whenPersistedContextUsageReady?.() ?? Promise.resolve(),
    currentWorkAtRest: async (sessionId: string) => {
      await context().conversation(sessionId)
      const { deps, sessions } = context()
      return hostStructuredAgentSessionCurrentWork({ store: deps.store, sessions }, sessionId)
    },
    namingPrompt: async (sessionId: string, hostStartedAt?: number) =>
      (await journalOf(sessionId)).reads.namingPrompt(hostStartedAt),
    approvalPrompt: async (sessionId: string, itemId: string) =>
      (await journalOf(sessionId)).reads.item(itemId),
    automationRun: async (sessionId: string, messageId: string, inputIds: readonly string[]) =>
      (await journalOf(sessionId)).reads.automationRun(messageId, inputIds),
    /** Opened at rest; pending prompts wait only while the conversation can answer them. */
    agentReadPage: (sessionId: string, limit: number): Promise<AgentReadJournalPage> =>
      readAgentConversationPage(context(), sessionId, limit),

    readModelCatalog,
    attentionReads: {
      workspace: async (
        location: AgentSessionExecutionLocation
      ): Promise<(StructuredAttentionRead & { scope: AgentSessionExecutionLocation })[]> => {
        const { deps, sessions } = context()
        const reads = await Promise.all(
          (await deps.store.workspaceAttentionReads(location)).map(async (read) => {
            const journal = sessions.get(read.sessionId)?.journal
            try {
              return journal
                ? { ...read, observedCursor: await journal.readInOrder(journal.reads.cursor) }
                : read
            } catch (error) {
              deps.logger.warn('capturing a workspace attention boundary failed', {
                scope: 'workspace-attention-read',
                sessionId: read.sessionId,
                error
              })
              return null
            }
          })
        )
        return reads.flatMap((read) => (read ? [read] : []))
      },
      sessionLocation: (id: string): AgentSessionExecutionLocation | null =>
        context().deps.store.getConversation(id)?.location ?? null
    },
    holdMailSources: (attempts: readonly JournalMailAttempt[], signal: AbortSignal) => {
      const { serialize, sessions, deps, conversation, seal } = context()
      return holdStructuredMailSources(
        { serialize, sessions, store: deps.store, conversation, seal },
        attempts,
        signal
      )
    },
    queuedSendAnswer: async (id: string, messageId: string) =>
      queuedSendAnswer(await journalOf(id), messageId),
    mailObservation: async (attempt: JournalMailAttempt) =>
      (await journalOf(attempt.session_id)).reads.mailObservation(attempt),
    sendAnswer: async (id: string, messageId: string) =>
      structuredSendAnswer(
        await journalOf(id),
        (operationId) => context().deps.store.readCommandReceipt({ kind: 'global' }, operationId),
        id,
        messageId
      ),
    readCommands: (id: string, commandsOnRequest = false) =>
      context().clientDelivery.readCommandsSettled(id, commandsOnRequest),
    supportsCreate: (location: AgentSessionExecutionLocation, agent: string) =>
      providerSupport.adapterSupportsCreate(context().deps.adapter, location, agent),
    knownAgentIds: () => providerSupport.knownAgentIds(context().deps),
    subscribe: (
      input: AgentSessionSubscribeInput,
      background: { subscribe: (input: AgentSessionSubscribeInput) => Promise<() => void> }
    ): Promise<() => void> =>
      atRestHistory.subscribe(input, (wrapped) => background.subscribe(wrapped)),
    revealSession: (id: string) => revealStructuredAgentSession(context().deps, id, openForReveal),
    sessionAgent: (id: string) => context().deps.store.getConversation(id)?.provider ?? null,
    /** After an out-of-turn options write, so an open tab re-reads the chat's options. */
    publishStatus: (id: string) => context().publishStatus(id),
    /** The home a running child launched under. ACP adapters report none, so `orPinned` falls
     *  back to the record's pinned home while a child runs. */
    childAccountHome: (id: string, orPinned = false) => {
      const { sessions, deps } = context()
      const child = sessions.get(id)?.child
      return child && orPinned
        ? (child.accountHome ?? deps.store.getConversation(id)?.accountHome)
        : child?.accountHome
    },
    childLaunchPermissionMode: (id: string) => context().sessions.get(id)?.child?.permissionMode,
    /** The saved account a running child launched on, when its agent names one. */
    childAccountKey: (id: string): string | undefined =>
      context().sessions.get(id)?.child?.accountKey,
    /** Includes unreadable chat records. */
    holdsSessions: () => context().deps.store.holdsRecords(),
    openConversationCount: () => context().sessions.size,
    /** Its agent is still starting: acquiring its process, or attached but not yet answering. */
    agentStarting: (id: string): boolean => {
      const { runtimeState, sessions } = context()
      return runtimeState.startFlights.has(id) || sessions.get(id)?.child?.phase === 'starting'
    },
    /** The send its attached agent was started for; undefined when no send started it. */
    agentStartedFor: (id: string): string | undefined =>
      context().sessions.get(id)?.child?.startedFor,
    hasRunningAgent: (agent: string): boolean => {
      const { runtimeState, sessions, deps } = context()
      const matches = (id: string) => {
        const provider = deps.store.getConversation(id)?.provider
        return !provider || optionCatalogAgent(provider) === optionCatalogAgent(agent)
      }
      for (const [id, session] of sessions) {
        if (session.child && matches(id)) {
          return true
        }
      }
      return runtimeState.startFlights.startingSessionIds().some(matches)
    },
    /** Its agent is attached, or a start is under way. */
    agentRunning: (id: string): boolean => {
      const { runtimeState, sessions } = context()
      return runtimeState.startFlights.has(id) || sessions.get(id)?.child != null
    },
    /** Its Codex is writing an answer, which a steer would cut off. */
    writingAnswer: (id: string): boolean => liveCodex(id)?.writingAnswer === true,
    /** When its Codex's latest sleep ends, or ended. */
    sleepingUntil: (id: string): number | undefined => liveCodex(id)?.sleepingUntil,
    /** Live helper-agent background command state for in-turn model-wait holds. */
    helperBackgroundCommand: (id: string): { running: boolean; endedAt?: number } | undefined =>
      context().deps.adapter.helperBackgroundCommand?.(id),
    /** Chats whose running agent an app quit would stop rather than hand to the terminal daemon. */
    agentsStoppedByQuit: (): RemoteServerUpdateStoppedChat[] => {
      const { sessions, deps, runtimeState } = context()
      const running = [...sessions].flatMap(([sessionId, { child }]) =>
        child && !quitKeepsStructuredAgent(sessionId, child) ? [sessionId] : []
      )
      // Quit aborts every start still acquiring its agent (abort-acquires), so those stop too.
      const starting = runtimeState.startFlights
        .startingSessionIds()
        .filter(
          (sessionId) =>
            !sessions.get(sessionId)?.child && !quitKeepsStartingStructuredAgent(sessionId)
        )
      return [...running, ...starting].map((sessionId) => {
        const record = deps.store.getConversation(sessionId)
        return {
          sessionId,
          agent: record?.provider ?? null,
          worktreeId: record?.location.workspaceId ?? null,
          title: record ? agentSessionRecordShownName(deps.store, record) : null
        }
      })
    },
    /** A decided start's acquire is still out, and no later start's child is attached. */
    startWindingDown: (id: string): boolean => {
      const { runtimeState, sessions } = context()
      return !sessions.get(id)?.child && runtimeState.startFlights.attempting(id)
    },
    /** A cancelled start's provider work, including releasing what it acquired, has ended. */
    startAttemptsEnded: (id: string) => context().runtimeState.startFlights.attemptsEnded(id),
    onSessionsHeld: (listener: () => void) => context().deps.store.onHeldChange(listener),
    subscriberCount: (id: string) => context().clientDelivery.subscribers.subscriberCount(id),
    readChildWork: (id: string) => context().clientDelivery.readChildWork(id),
    readBackgroundWork: (id: string) => context().clientDelivery.backgroundWork.read(id),
    subscribeBackgroundWork: (
      fn: Parameters<StructuredAgentSessionClientDelivery['backgroundWork']['subscribe']>[0],
      id?: string
    ) => context().clientDelivery.backgroundWork.subscribe(fn, id)
  }
}
