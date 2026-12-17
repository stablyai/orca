import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/agent-session-recovery-capsule'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { StructuredAgentSessionSendSettlement } from '../delivery/structured-agent-session-send-settlement'
import type { StructuredAgentSessionRestartOfferSession } from './structured-agent-session-restart-offer-withdrawal'

export const BASE_TIME = 1_800_000_000_000
export const WORKSPACE_ID = 'workspace-restart-deadline'

export const roots: string[] = []
export const openJournals: SqlAgentSessionJournal[] = []
export const openSettlements: StructuredAgentSessionSendSettlement[] = []
export const openRestarts: { dispose: () => void; drain: () => Promise<void> }[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  const restarts = openRestarts.splice(0)
  for (const restart of restarts) {
    restart.dispose()
  }
  for (const settlement of openSettlements.splice(0)) {
    settlement.closeAll()
  }
  await Promise.allSettled(restarts.map((restart) => restart.drain()))
  await Promise.allSettled(openJournals.splice(0).map((journal) => journal.close()))
  await closeTestAgentSessionRecordStores()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

type Settled = 'accept' | 'reject' | 'unknown' | 'offline'
type SessionBehavior = Settled | 'attempt-ended-unanswered' | 'hang' | 'slow-handover'

type HarnessSession = {
  sessionId: string
  fence: number
  journal: SqlAgentSessionJournal
  entry: StructuredAgentSessionRestartOfferSession
  marker: AgentSessionResumeMarker
  clientMessageId?: string
}

export async function seedRestartSessions(input: {
  sessions: readonly {
    sessionId: string
    behavior: SessionBehavior
    queuedPause?: true
    delayMs?: number
  }[]
  answerWaitMs: number
  fastDispatchedTimeout?: true
  onPublishStatus?: (sessionId: string, phase: string | undefined) => void
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-restart-deadline-'))
  roots.push(root)
  let clock = BASE_TIME
  const now = () => {
    clock += 10
    return clock
  }

  const store = await openTestAgentSessionRecordStore(root)
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const capsule = new AgentSessionRecoveryCapsule(root)
  const sessionsMap = new Map<string, StructuredAgentSessionRestartOfferSession>()
  const byId = new Map<string, HarnessSession>()
  const behaviors = new Map<string, SessionBehavior>()
  const delays = new Map<string, number | undefined>()

  for (const [index, spec] of input.sessions.entries()) {
    const providerSessionId = `prov-${spec.sessionId}`
    const reserved = await store.reserveOwner({
      sessionId: spec.sessionId,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: WORKSPACE_ID,
        workspaceKind: 'git-worktree'
      },
      provider: 'claude',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
      expectedFence: null,
      spawnToken: `spawn-${index}`,
      claimKeyId: 'key-1',
      handoffOperationId: null,
      probe: { outcome: 'reservation-unused' },
      operation: {
        callerKey: 'client-1',
        operationId: `${BASE_TIME + index}-${'1'.repeat(32)}`,
        fingerprint: `fp-${index}`
      },
      now: now()
    })
    const fence = reserved.record.lease.runtimeFence
    await store.commitProcessIdentity({
      sessionId: spec.sessionId,
      fence,
      process: {
        hostId: 'local',
        pid: 4100 + index,
        processStartTimeMs: BASE_TIME,
        spawnToken: `spawn-${index}`
      },
      now: now()
    })
    await store.proveOwner({
      sessionId: spec.sessionId,
      fence,
      link: {
        linkId: `link-${index}`,
        handle: claudeProviderHandle(providerSessionId, null),
        origin: 'created',
        mintedAtFence: fence,
        observedAt: now()
      },
      launchAccount: { kind: 'untracked' },
      now: now()
    })

    const journal = await SqlAgentSessionJournal.open({
      database: journalDatabase,
      identity: {
        sessionId: spec.sessionId,
        workspaceId: WORKSPACE_ID,
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle(providerSessionId, null)
      },
      now
    })
    openJournals.push(journal)

    await journal.appendItem(
      { provider: 'claude', sessionId: providerSessionId, uuid: `prompt-${spec.sessionId}` },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'finish the build' }] },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    if (spec.queuedPause) {
      await journal.queuedMessages.insert({
        messageId: `queued-${spec.sessionId}`,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'queued next' }] },
        deliveryMode: 'queue'
      })
      await journal.markQueueReopen(fence, 'restart')
    }

    const entry: StructuredAgentSessionRestartOfferSession = {
      journal,
      child: null
    }
    sessionsMap.set(spec.sessionId, entry)
    behaviors.set(spec.sessionId, spec.behavior)
    delays.set(spec.sessionId, spec.delayMs)
    const marker: AgentSessionResumeMarker = {
      sessionId: spec.sessionId,
      work: { kind: 'turn', id: `turn-${spec.sessionId}` },
      recordedAt: now(),
      trigger: 'quit',
      providerHandleRoot: `claude:${JSON.stringify(providerSessionId)}`,
      teardownId: 'teardown-1',
      latestUserItemId: null,
      journalCursor: journal.cursor()
    }
    byId.set(spec.sessionId, { sessionId: spec.sessionId, fence, journal, entry, marker })
  }

  await capsule.record(
    [...byId.values()].map((item) => item.marker),
    now()
  )

  return { store, journalDatabase, capsule, sessionsMap, byId, behaviors, delays, now }
}
