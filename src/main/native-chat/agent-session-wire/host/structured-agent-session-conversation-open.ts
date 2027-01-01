import { isPermanentJournalFailure } from '../recovery/structured-agent-session-recovery-retry'
import { prWatchStorage } from '../../../github/pr-watch/pr-watch-storage'
// Open and settle the crash boundary before any reader, command or child: damaged journals fail;
// handed-over sends remain permanently unknown. Unhanded personal text becomes a paused card,
// other unhanded sends are rejected (journal-unsent-send-hold.ts / queued-message-pause.ts).
// Settlement needs no lease and starts no provider child.

import {
  agentSessionRunPlacement,
  deathEvidenceEndsRun
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import { keptRunningProviderRelayPid } from '../../../provider-relay/app-provider-relays'
import { structuredAgentSessionKeptAtOpen } from './structured-agent-session-kept-at-open'
import type { JournalSqlDatabase } from '../../agent-session-journal/database/journal-sql-database'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { openAgentSessionJournal } from '../../agent-session-journal/store/journal-store-factory'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { UsageLimitContinueIdentity } from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import {
  attachParamsForRecord,
  journalIdentityFor
} from '../acquisition/structured-agent-session-attach'
import { writeOwedProviderSwitchDivider } from '../operations/structured-agent-session-provider-handoff'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import * as pendingRepair from '../delivery/structured-agent-session-pending-gone-run-commit'
import { returnUnreadStructuredAgentSessionSends } from './structured-agent-session-unread-sends'
import { repairRunningUsageLimitTurn } from '../recovery/structured-agent-session-usage-limit-chain'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'
import { catchUpGoneRun } from './structured-agent-session-gone-run-history'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'

export type OpenedStructuredAgentSessionConversation = {
  session: StructuredAgentSessionHostSession
  incomplete?: boolean
  pendingGoneRunRepair?: pendingRepair.PendingGoneRunRepairEvidence
}

export type StructuredAgentSessionConversationOpenDeps = {
  store: Pick<
    AgentSessionRecordStore,
    'getConversation' | 'replacedRuntime' | 'usageLimitContinueCancelReceipt'
  > &
    Partial<Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>>
  onKeptAgentGone?: StructuredAgentSessionHostDeps['onKeptAgentGone']
  journalDatabase: JournalSqlDatabase
  logger: StructuredAgentSessionHostDeps['logger']
  agents?: Pick<StructuredAgentRegistry, 'registration'>
  turnContext?: StructuredAgentSessionHostDeps['turnContext']
}

/** A chat whose last run ended while no agent of this app held it. */
export type StructuredAgentSessionGoneRun = {
  record: AgentSessionConversationView
  journal: AgentSessionJournal
  /** Present when the host admits a running root for gone-run catch-up. */
  runningItem?: AgentJournalRenderItem
  logger: StructuredAgentSessionHostDeps['logger']
  assertCurrent?: () => void
  /** The history read shows the chat's context was compacted. */
  onCompacted?: () => Promise<void>
  /** Aborted when the chat closes or the host stops. */
  signal?: AbortSignal
}

/** Acquisition retains prior death evidence because reservation clears it. */
export type StructuredAgentSessionConversationOpenOptions = {
  acquisition?: boolean
  /** Quit invalidates a cold open until its journal belongs to the host. */
  signal?: AbortSignal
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
  if (options.signal?.aborted) {
    return null
  }
  const open = context.sessions.get(sessionId)
  if (open) {
    return open
  }
  const record = context.deps.store.getConversation(sessionId)
  if (!record) {
    return null
  }
  const opened = await openStructuredAgentSessionConversationJournal(context.deps, record, options)
  // Quit may have passed its close snapshot while the journal was opening.
  if (options.signal?.aborted) {
    await opened.session.journal.close()
    return null
  }
  await context.adoptOpened(sessionId, opened)
  return options.signal?.aborted ? null : opened.session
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
  if (record.chatMove) {
    const journal = await openAgentSessionJournal({
      identity,
      database: deps.journalDatabase,
      signal: options.signal,
      locked: true
    })
    return { session: { journal, params, child: null } }
  }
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
    signal: options.signal,
    ...(kept ? {} : { recover: { fence } }),
    ...(keptWriter ? { keptWriter: true as const } : {}),
    onRecoveryFailure: ({ step, failure }) => {
      const messages = {
        'pending-unknown': 'marking pending sends unknown on open failed',
        'dsh-tasks': 'recovering imported DSH task results failed on open',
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
  const session = { journal, params, child: null }
  if (options.signal?.aborted) {
    return { session }
  }
  // Close immediately on quit so a late recovery read cannot settle a replacement host’s turn.
  const retire = () => {
    // The caller awaits this same close before returning.
    void journal.close().catch(() => {})
  }
  options.signal?.addEventListener('abort', retire, { once: true })
  try {
    options.onJournalOpened?.(journal)
    // No local child writes unopened journals; settle the gone generation before readers/new children.
    let settled: Omit<OpenedStructuredAgentSessionConversation, 'session'> = {}
    if (!options.acquisition && !kept) {
      settled = await settleGoneGeneration(deps, record, journal, { ...options, readHistory: true })
      if (!settled.incomplete) {
        await endGoneRunRecovery(deps, record)
      }
    }
    try {
      if (options.signal?.aborted) {
        return { session }
      }
      // CI lines that landed while the chat was closed go in before any new turn can start.
      const database = prWatchStorage(deps.journalDatabase)
      if (
        !database.readOnly &&
        (await database.read({ kind: 'has-delivery', chatId: sessionId }))
      ) {
        const delivery = await import('../../../github/pr-watch/pr-event-delivery')
        await delivery.deliverPendingPullRequestEvents({
          database,
          journal,
          sessionId,
          fence,
          signal: options.signal
        })
      }
    } catch (error) {
      deps.logger.warn('appending CI lines on open failed', {
        scope: 'open-pr-events',
        sessionId,
        error
      })
    }
    // A switch that committed before its divider row landed gets the row now.
    const switched = keptWriter || options.signal?.aborted ? null : store?.getRecord?.(sessionId)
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
    return { session, ...settled }
  } catch (error) {
    await journal.close().catch(() => {})
    throw error
  } finally {
    options.signal?.removeEventListener('abort', retire)
  }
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
): Promise<pendingRepair.PendingGoneRunRepairEvidence | undefined> {
  const r = deps.store.getConversation(sessionId)
  if (!r) {
    return undefined
  }
  const settled = await settleGoneGeneration(deps, r, session.journal, {
    readHistory: !session.child
  })
  if (!settled.incomplete) {
    await endGoneRunRecovery(deps, r)
    if (!session.child) {
      deps.onKeptAgentGone?.(sessionId, r.currentFence, session.journal)
    }
  }
  return settled.pendingGoneRunRepair
}

async function settleGoneGeneration(
  deps: Pick<StructuredAgentSessionConversationOpenDeps, 'logger' | 'agents' | 'turnContext'> &
    Partial<Pick<StructuredAgentSessionConversationOpenDeps, 'store'>>,
  record: AgentSessionConversationView,
  journal: AgentSessionJournal,
  options?: StructuredAgentSessionConversationOpenOptions & { readHistory: boolean }
): Promise<Omit<OpenedStructuredAgentSessionConversation, 'session'>> {
  const assertCurrent = options?.assertGoneRunCurrent
  const fg = Boolean(options?.readHistory && !options.skipStaleOnIncomplete && !assertCurrent)
  try {
    let transient = false
    let running = await journal.reads.runningTurn({ root: true }).catch((error: unknown) => {
      if (!fg || isPermanentJournalFailure(error)) {
        throw error
      }
      const fields = { scope: 'open-gone-run-history', sessionId: record.sessionId, error }
      deps.logger.warn("reading a gone agent's running turn on open failed", fields)
      return undefined
    })
    assertCurrent?.()
    let repaired =
      running === undefined &&
      (await repairRunningUsageLimitTurn(journal, record.currentFence, undefined, (r) => {
        running = r
      }))
    assertCurrent?.()
    if (options?.readHistory && !repaired && running && isRootAgentJournalItem(running.item)) {
      const incomplete = await catchUpGoneRun(deps, record, journal, assertCurrent, running.item)
      assertCurrent?.()
      if (incomplete && options.skipStaleOnIncomplete) {
        return { incomplete: true }
      }
      transient = incomplete
      running = await journal.reads.runningTurn({ root: true })
      assertCurrent?.()
    }
    if (!repaired && running) {
      repaired = await repairRunningUsageLimitTurn(journal, record.currentFence, running)
      assertCurrent?.()
    }
    const prove = deps.agents?.registration(record.provider)?.adapter.proveGoneRunUsageLimit
    const cap = fg && transient && !repaired && prove ? running?.item : undefined
    const rep = deps.store?.replacedRuntime(record.sessionId)
    const p = await pendingRepair.settleStaleAndCapturePendingRepair(record, journal, rep, cap)
    const { adapter } = deps.agents?.registration(record.provider) ?? {}
    await returnUnreadStructuredAgentSessionSends(adapter, record, journal)
    return p ? { pendingGoneRunRepair: p } : {}
  } catch (error) {
    assertCurrent?.()
    if (assertCurrent && isPermanentJournalFailure(error)) {
      throw error
    }
    const fields = { scope: 'open-dead-generation', sessionId: record.sessionId, error }
    deps.logger.warn("settling a gone agent's work on open failed", fields)
    return { incomplete: true }
  }
}

/** Only for a run its daemon proved gone: a failed start's death evidence says nothing about it. */
async function endGoneRunRecovery(
  deps: Parameters<typeof settleGoneGeneration>[0],
  record: AgentSessionConversationView
): Promise<void> {
  const run = agentSessionRunPlacement(record)
  if (
    run?.kind !== 'relayed' ||
    !run.agent.runtime ||
    deathEvidenceEndsRun(record.ownerObservation.deathEvidence, run.fence)
  ) {
    return
  }
  const { sessionId } = record
  try {
    await deps.store?.updateRecord?.(sessionId, { kind: 'gone-run-settled', fence: run.fence })
  } catch (error) {
    const fields = { scope: 'open-gone-run-settled', sessionId, error }
    deps.logger.warn("recording a gone agent's settled run failed", fields)
  }
}
