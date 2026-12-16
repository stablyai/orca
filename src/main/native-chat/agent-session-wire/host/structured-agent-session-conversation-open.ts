import { isPermanentJournalFailure } from '../recovery/structured-agent-session-recovery-retry'
import { prWatchStorage } from '../../../github/pr-watch/pr-watch-storage'
// Open and settle the crash boundary before any reader, command or child: damaged journals fail;
// handed-over sends remain permanently unknown. Unhanded personal text becomes a paused card,
// other unhanded sends are rejected (journal-unsent-send-hold.ts / queued-message-pause.ts).
// Settlement needs no lease and starts no provider child.

import { keptRunningProviderRelayPid } from '../../../provider-relay/app-provider-relays'
import { structuredAgentSessionKeptAtOpen } from './structured-agent-session-kept-at-open'
import type { JournalSqlDatabase } from '../../agent-session-journal/database/journal-sql-database'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import { openAgentSessionJournal } from '../../agent-session-journal/journal-store-factory'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { UsageLimitContinueIdentity } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import {
  attachFingerprintFields,
  journalIdentityFor,
  type AgentSessionAttachParams
} from '../acquisition/structured-agent-session-attach'
import { deliverPendingPullRequestEvents } from '../../../github/pr-watch/pr-event-delivery'
import { writeOwedProviderSwitchDivider } from '../operations/structured-agent-session-provider-handoff'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import '../termination/structured-agent-session-dead-generation-settlement'
import { settleStaleStructuredAgentSessionState } from '../termination/structured-agent-session-stale-state-settlement'
import { repairRunningUsageLimitTurn } from '../recovery/structured-agent-session-usage-limit-chain'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'

export type OpenedStructuredAgentSessionConversation = {
  session: StructuredAgentSessionHostSession
  incomplete?: boolean
}

export type StructuredAgentSessionConversationOpenDeps = {
  store: Pick<
    AgentSessionRecordStore,
    'getConversation' | 'replacedRuntime' | 'usageLimitContinueCancelReceipt'
  > &
    Partial<Pick<AgentSessionRecordStore, 'getRecord'>>
  journalDatabase: JournalSqlDatabase
  logger: StructuredAgentSessionHostDeps['logger']
  agents?: Pick<StructuredAgentRegistry, 'registration'>
}

/** A chat whose last run ended while no agent of this app held it. */
export type StructuredAgentSessionGoneRun = {
  record: AgentSessionConversationView
  journal: AgentSessionJournal
  /** Present when the host admits a running root for gone-run catch-up. */
  runningItem?: AgentJournalRenderItem
  logger: StructuredAgentSessionHostDeps['logger']
  assertCurrent?: () => void
  /** Aborted when the chat closes or the host stops. */
  signal?: AbortSignal
}

/** Acquisition retains prior death evidence because reservation clears it. */
export type StructuredAgentSessionConversationOpenOptions = {
  acquisition?: boolean
  skipStaleOnIncomplete?: boolean
  assertGoneRunCurrent?: () => void
  onJournalOpened?: (journal: AgentSessionJournal) => void
}

export type StructuredAgentSessionConversationOpenContext = {
  deps: StructuredAgentSessionConversationOpenDeps
  sessions: Map<string, StructuredAgentSessionHostSession>
  adoptOpened: (
    sessionId: string,
    opened: OpenedStructuredAgentSessionConversation
  ) => Promise<void>
}

/** Caller holds serialization so the open-or-absent decision is exact. */
export async function openStructuredAgentSessionConversation(
  context: StructuredAgentSessionConversationOpenContext,
  sessionId: string,
  options: StructuredAgentSessionConversationOpenOptions = {}
): Promise<StructuredAgentSessionHostSession | null> {
  const open = context.sessions.get(sessionId)
  if (open) {
    return open
  }
  const record = context.deps.store.getConversation(sessionId)
  if (!record) {
    return null
  }
  const opened = await openStructuredAgentSessionConversationJournal(context.deps, record, options)
  await context.adoptOpened(sessionId, opened)
  return opened.session
}

/** Caller adopts the unindexed journal; settlement needs store ownership history. */
export async function openStructuredAgentSessionConversationJournal(
  deps: StructuredAgentSessionConversationOpenDeps,
  record: AgentSessionConversationView,
  options?: StructuredAgentSessionConversationOpenOptions
): Promise<OpenedStructuredAgentSessionConversation>
export async function openStructuredAgentSessionConversationJournal(
  deps: Omit<StructuredAgentSessionConversationOpenDeps, 'store'>,
  record: AgentSessionConversationView,
  options: { acquisition: true }
): Promise<OpenedStructuredAgentSessionConversation>
export async function openStructuredAgentSessionConversationJournal(
  deps: Omit<StructuredAgentSessionConversationOpenDeps, 'store'> &
    Partial<Pick<StructuredAgentSessionConversationOpenDeps, 'store'>>,
  record: AgentSessionConversationView,
  options: StructuredAgentSessionConversationOpenOptions = {}
): Promise<OpenedStructuredAgentSessionConversation> {
  const { sessionId } = record
  const fence = record.currentFence
  const params = attachParamsForRecord(record, {
    clientOperationId: `read-restore:${sessionId}`,
    expectedRuntimeFence: fence
  })
  const identity = journalIdentityFor(record, params)
  const { store } = deps
  // An agent the terminal host kept running is not gone: its turn, sends and queue go on once it
  // reattaches, so nothing of the last run is recovered or settled here.
  const kept =
    !options.acquisition &&
    !options.assertGoneRunCurrent &&
    (await structuredAgentSessionKeptAtOpen(record))
  options.assertGoneRunCurrent?.()
  // A reattach's own open comes after the launch listing it reattaches from, so no wait here.
  const keptWriter =
    kept || (options.acquisition && keptRunningProviderRelayPid(sessionId) !== null)
  const journal = await openAgentSessionJournal({
    identity,
    database: deps.journalDatabase,
    ...(kept ? {} : { recover: { fence } }),
    ...(keptWriter ? { keptWriter: true as const } : {}),
    onRecoveryFailure: ({ step, failure }) => {
      const messages = {
        'pending-unknown': 'marking pending sends unknown on open failed',
        'hold-unsent': 'settling sends an earlier process left queued failed on open',
        'withdraw-derived': 'withdrawing replaced restart work failed on open',
        'queue-reopen': 'marking a reopened queue failed'
      }
      deps.logger.warn(messages[step], {
        scope: `open-${step}`,
        sessionId,
        error: restoreJournalSqlFailure(failure)
      })
    },
    // Without a record store (acquisition-only opens) there is no continuation to withdraw.
    ...(store
      ? {
          withdrawStoppedCut: (cut: UsageLimitContinueIdentity) =>
            store.usageLimitContinueCancelReceipt(sessionId, cut)
        }
      : {})
  })
  options.onJournalOpened?.(journal)
  // No local child writes unopened journals; settle the gone generation before readers/new children.
  let incomplete = false
  if (!options.acquisition && !kept) {
    incomplete = await settleGoneGeneration(deps, record, journal, {
      ...options,
      readHistory: true
    }).catch(async (error: unknown) => {
      await journal.close().catch(() => {})
      throw error
    })
  }
  try {
    // CI lines that landed while the chat was closed go in before any new turn can start.
    await deliverPendingPullRequestEvents({
      database: prWatchStorage(deps.journalDatabase),
      journal,
      sessionId,
      fence
    })
  } catch (error) {
    deps.logger.warn('appending CI lines on open failed', {
      scope: 'open-pr-events',
      sessionId,
      error
    })
  }
  // A switch that committed before its divider row landed gets the row now.
  const switched = keptWriter ? null : store?.getRecord?.(sessionId)
  if (switched?.providerSwitchDivider) {
    try {
      await writeOwedProviderSwitchDivider(journal, switched)
    } catch (error) {
      deps.logger.warn('writing an owed switch divider on open failed', {
        scope: 'open-switch-divider',
        sessionId,
        error
      })
    }
  }
  return { session: { journal, params, child: null }, ...(incomplete ? { incomplete: true } : {}) }
}

/** New released-owner death proof can refine prior unverifiable work; no-op after revision. */
export async function resettleOpenStructuredAgentSessionConversation(
  deps: StructuredAgentSessionConversationOpenDeps,
  sessionId: string,
  session: StructuredAgentSessionHostSession | undefined
): Promise<void> {
  const record = deps.store.getConversation(sessionId)
  if (session && record?.ownerObservation.deathEvidence) {
    await settleGoneGeneration(deps, record, session.journal)
  }
}

/** A kept agent ended before it could be reattached; its turn settles as any gone one does. */
export async function settleGoneStructuredAgentSessionGeneration(
  deps: StructuredAgentSessionConversationOpenDeps,
  sessionId: string,
  session: StructuredAgentSessionHostSession
): Promise<void> {
  const record = deps.store.getConversation(sessionId)
  if (record) {
    await settleGoneGeneration(deps, record, session.journal, { readHistory: !session.child })
  }
}

async function settleGoneGeneration(
  deps: Pick<StructuredAgentSessionConversationOpenDeps, 'logger' | 'agents'> &
    Partial<Pick<StructuredAgentSessionConversationOpenDeps, 'store'>>,
  record: AgentSessionConversationView,
  journal: AgentSessionJournal,
  /** Only where no agent of this app writes the chat. */
  options?: StructuredAgentSessionConversationOpenOptions & { readHistory: boolean }
): Promise<boolean> {
  const assertCurrent = options?.assertGoneRunCurrent
  try {
    let running = await journal.reads.runningTurn({ root: true })
    assertCurrent?.()
    if (options?.readHistory && running && isRootAgentJournalItem(running.item)) {
      const incomplete = await catchUpGoneRun(deps, record, journal, assertCurrent, running.item)
      assertCurrent?.()
      if (incomplete && options.skipStaleOnIncomplete) {
        return true
      }
      running = await journal.reads.runningTurn({ root: true })
      assertCurrent?.()
    }
    if (running) {
      await repairRunningUsageLimitTurn(journal, record.currentFence, running)
      assertCurrent?.()
    }
    await settleStaleStructuredAgentSessionState({
      journal,
      sessionId: record.sessionId,
      fence: record.currentFence,
      acquisitionGeneration: null,
      deathEvidence: record.ownerObservation.deathEvidence ?? null,
      replaced: deps.store?.replacedRuntime(record.sessionId),
      failureTextContext: structuredAgentSessionFailureWordsContext(record)
    })
  } catch (error) {
    assertCurrent?.()
    if (assertCurrent && isPermanentJournalFailure(error)) {
      throw error
    }
    // Best effort; next open/acquisition retries.
    const fields = { scope: 'open-dead-generation', sessionId: record.sessionId, error }
    deps.logger.warn("settling a gone agent's work on open failed", fields)
    return true
  }
  return false
}

/** A turn the gone run left running may have finished in the agent's own history; read that first. */
async function catchUpGoneRun(
  deps: Pick<StructuredAgentSessionConversationOpenDeps, 'logger' | 'agents'>,
  record: AgentSessionConversationView,
  journal: AgentSessionJournal,
  assertCurrent?: () => void,
  runningItem?: AgentJournalRenderItem
): Promise<boolean> {
  const adapter = deps.agents?.registration(record.provider)?.adapter
  if (!adapter?.catchUpGoneRun) {
    return false
  }
  try {
    const input = { record, journal, runningItem, logger: deps.logger, assertCurrent }
    return (await adapter.catchUpGoneRun(input)) === 'incomplete'
  } catch (error) {
    assertCurrent?.()
    if (assertCurrent && isPermanentJournalFailure(error)) {
      throw error
    }
    // Settlement goes on as it would without the history.
    const fields = { scope: 'open-gone-run-history', sessionId: record.sessionId, error }
    deps.logger.warn("reading a gone agent's history on open failed", fields)
    return true
  }
}

export function attachParamsForRecord(
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location' | 'provider' | 'accountHome'>,
  input: {
    clientOperationId: string
    expectedRuntimeFence: number
  }
): AgentSessionAttachParams {
  const params: AgentSessionAttachParams = {
    envelope: {
      sessionId: record.sessionId,
      clientOperationId: input.clientOperationId,
      expectedRuntimeFence: input.expectedRuntimeFence,
      payloadFingerprint: ''
    },
    location: record.location,
    provider: record.provider,
    agent: record.provider,
    accountHome: record.accountHome,
    runtimeKind: 'native'
  }
  return {
    ...params,
    envelope: {
      ...params.envelope,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.attach',
        sessionId: record.sessionId,
        fields: attachFingerprintFields(params)
      })
    }
  }
}
