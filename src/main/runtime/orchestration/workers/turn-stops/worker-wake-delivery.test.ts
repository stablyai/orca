import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import {
  formatOrcaSessionAddress,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecordReader } from '../../addressing/session-lineage/structured-session-lineage'
import type { ChatMailAdmitFacts } from '../../mailbox/delivery-hold/mailbox-delivery-hold'
import { createWorkerWakeabilityCheck, deliverWorkerCommandWake } from './worker-wake-delivery'

const SESSION_ID = parseOrcaSessionAddress('orca_session_id:22222222-2222-4222-8222-222222222222')!

function sessionRecord(sessionId: string): AgentSessionConversationView {
  return {
    schemaVersion: 2,
    sessionId,
    provider: 'antigravity',
    accountHome: { variable: 'HOME', path: '/tmp' },
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'repo::/w',
      workspaceKind: 'git-worktree'
    },
    providerHandleChain: [],
    createdAt: 1,
    updatedAt: 1,
    currentFence: 1,
    neverStarted: false,
    ownerObservation: {
      claimStatus: 'live',
      handoffStage: null,
      handoffOperationId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      provenHandleLinkId: null,
      leaseDeadlineAt: 100,
      lastRenewedAt: 1,
      deathEvidence: null,
      unreconciled: false
    }
  }
}

describe('reliable worker wake delivery', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string
  let notified: [string, string][]

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'wake reliability',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
    })
    runId = run.id
    const task = db.createTask({ spec: 'run command', runId })
    dispatchId = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: formatOrcaSessionAddress(SESSION_ID),
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    notified = []
  })

  afterEach(() => {
    db.close()
  })

  function leadEscalations(): { id: string; subject: string; body: string; priority: string }[] {
    return db.db
      .prepare(
        `SELECT id, subject, body, priority FROM messages
          WHERE to_handle = ? AND type = 'escalation' ORDER BY rowid`
      )
      .all(`run:${runId}`)
      .map((row) => ({
        id: String(row.id),
        subject: String(row.subject),
        body: String(row.body),
        priority: String(row.priority)
      }))
  }

  function workerMessages(): { id: string; from: string; subject: string; body: string }[] {
    return db.db
      .prepare(
        `SELECT id, from_handle, subject, body FROM messages
          WHERE to_handle = ? ORDER BY rowid`
      )
      .all(`dispatch:${dispatchId}`)
      .map((row) => ({
        id: String(row.id),
        from: String(row.from_handle),
        subject: String(row.subject),
        body: String(row.body)
      }))
  }

  function makeStore(options: { closed?: boolean } = {}): AgentSessionRecordReader {
    const rec = sessionRecord(SESSION_ID)
    return {
      getRecord: (id) => (id === SESSION_ID ? rec : null),
      listRecords: () => [rec],
      isSessionTabRetired: () => options.closed === true,
      isSessionInBackground: () => false
    }
  }

  async function runWake(
    admit: ChatMailAdmitFacts | null,
    options: {
      closed?: boolean
      dedupeKey?: string
      wakeMessageId?: string
      isStillValid?: () => boolean
    } = {}
  ) {
    const dispatch = db.getDispatchContextById(dispatchId)!
    const checkWorkerWakeability = createWorkerWakeabilityCheck({
      readStore: () => makeStore({ closed: options.closed }),
      readChatAdmit: async () => admit
    })
    return deliverWorkerCommandWake({
      db,
      target: { kind: 'local', dispatch },
      from: formatOrcaSessionAddress(SESSION_ID),
      wakeMessageId: options.wakeMessageId ?? 'msg_cmdwake_test1',
      dedupeKey: options.dedupeKey ?? 'wait:1',
      trigger: 'deadline',
      commands: ['node capture.mjs'],
      subject: 'Command wait reached 55 min',
      body: 'Your wait on `node capture.mjs` reached 55 min. Nothing was stopped.',
      isStillValid: options.isStillValid,
      deps: {
        notify: (h, t) => notified.push([h, t]),
        checkWorkerWakeability
      }
    })
  }

  it('wakes a reachable worker once through its Dispatch mailbox', async () => {
    const admit: ChatMailAdmitFacts = {
      attached: true,
      fenced: true,
      refusal: null,
      behindPrompt: false,
      turnRunning: false
    }
    const first = await runWake(admit)
    const second = await runWake(admit)

    expect(first).toEqual({ outcome: 'woke-worker' })
    expect(second).toEqual({ outcome: 'already-sent' })
    expect(workerMessages()).toEqual([
      {
        id: 'msg_cmdwake_test1',
        from: BACKGROUND_WAKE_SENDER,
        subject: 'Command wait reached 55 min',
        body: 'Your wait on `node capture.mjs` reached 55 min. Nothing was stopped.'
      }
    ])
    expect(leadEscalations()).toEqual([])
  })

  it('tells the lead right away once when the worker chat is closed', async () => {
    const first = await runWake(null, { closed: true })
    const second = await runWake(null, { closed: true })

    expect(first).toEqual({ outcome: 'reported-lead', reason: 'closed-chat' })
    expect(second).toEqual({ outcome: 'reported-lead', reason: 'closed-chat' })
    expect(workerMessages()).toEqual([])
    const alerts = leadEscalations()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]!.priority).toBe('high')
    expect(alerts[0]!.body).toContain('its chat was closed')
    expect(alerts[0]!.body).toContain('`node capture.mjs`')
    expect(notified).toEqual([[`run:${runId}`, 'escalation']])
  })

  it('tells the lead right away once when the worker hit a usage limit', async () => {
    const admit: ChatMailAdmitFacts = {
      attached: true,
      fenced: true,
      refusal: null,
      behindPrompt: false,
      turnRunning: false,
      failedTurn: { usageLimit: { state: 'off', off: 'setting', resetsAt: 1_700_000_060_000 } }
    }
    const result = await runWake(admit)

    expect(result).toEqual({ outcome: 'reported-lead', reason: 'usage-limit' })
    expect(workerMessages()).toEqual([])
    const alerts = leadEscalations()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]!.body).toContain('it hit its usage limit')
  })

  it('tells the lead right away once when an adopted turn cannot take mail', async () => {
    const admit: ChatMailAdmitFacts = {
      attached: true,
      fenced: true,
      refusal: null,
      behindPrompt: false,
      turnRunning: true,
      turnBlocksMail: true
    }
    const result = await runWake(admit)

    expect(result).toEqual({ outcome: 'reported-lead', reason: 'adopted-turn' })
    expect(workerMessages()).toEqual([])
    const alerts = leadEscalations()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]!.body).toContain('its active turn cannot take mail')
  })

  it('relays one escalation to the Run home right away for a legacy paired-server attachment', async () => {
    const result = await deliverWorkerCommandWake({
      db,
      target: {
        kind: 'remote',
        attachment: { dispatch_id: 'ctx_remote_1', task_id: 'task_remote_1' }
      },
      from: 'term_remote_worker',
      wakeMessageId: 'msg_cmdwake_remote',
      dedupeKey: 'wait:remote',
      trigger: 'command-ended',
      commands: ['pnpm test'],
      subject: 'Your background task finished',
      body: 'Orca: your background task ended.',
      deps: { notify: (h, t) => notified.push([h, t]) }
    })

    expect(result).toEqual({ outcome: 'reported-lead', reason: 'legacy-remote' })
    const relayed = db.db
      .prepare(
        "SELECT direction, kind, payload FROM federation_relay_items WHERE dispatch_id = 'ctx_remote_1'"
      )
      .all()
      .map((row) => ({
        direction: String(row.direction),
        kind: String(row.kind),
        payload: String(row.payload)
      }))
    expect(relayed).toHaveLength(1)
    expect(relayed[0]!.direction).toBe('to_home')
    expect(relayed[0]!.kind).toBe('escalation')
    expect(relayed[0]!.payload).toContain('legacy paired-server attachment')
  })

  it('skips wake when the wait becomes invalid while the wakeability probe is in flight', async () => {
    let valid = true
    const gate = Promise.withResolvers<ChatMailAdmitFacts | null>()
    const dispatch = db.getDispatchContextById(dispatchId)!
    const checkWorkerWakeability = createWorkerWakeabilityCheck({
      readStore: () => makeStore(),
      readChatAdmit: () => gate.promise
    })

    const pending = deliverWorkerCommandWake({
      db,
      target: { kind: 'local', dispatch },
      from: formatOrcaSessionAddress(SESSION_ID),
      wakeMessageId: 'msg_cmdwake_race',
      dedupeKey: 'wait:race',
      trigger: 'deadline',
      commands: ['node capture.mjs'],
      subject: 'Command wait reached 55 min',
      body: 'Your wait reached 55 min.',
      isStillValid: () => valid,
      deps: {
        notify: (h, t) => notified.push([h, t]),
        checkWorkerWakeability
      }
    })

    valid = false
    gate.resolve({
      attached: true,
      fenced: true,
      refusal: null,
      behindPrompt: false,
      turnRunning: false
    })

    expect(await pending).toEqual({ outcome: 'skipped-closed' })
    expect(workerMessages()).toEqual([])
    expect(leadEscalations()).toEqual([])
  })

  it('skips wake when the dispatch closes or stops while the wakeability probe is in flight', async () => {
    const gate = Promise.withResolvers<ChatMailAdmitFacts | null>()
    const dispatch = db.getDispatchContextById(dispatchId)!
    const checkWorkerWakeability = createWorkerWakeabilityCheck({
      readStore: () => makeStore(),
      readChatAdmit: () => gate.promise
    })

    const pending = deliverWorkerCommandWake({
      db,
      target: { kind: 'local', dispatch },
      from: formatOrcaSessionAddress(SESSION_ID),
      wakeMessageId: 'msg_cmdwake_closed_dispatch',
      dedupeKey: 'wait:closed-dispatch',
      trigger: 'deadline',
      commands: ['node capture.mjs'],
      subject: 'Command wait reached 55 min',
      body: 'Your wait reached 55 min.',
      deps: {
        notify: (h, t) => notified.push([h, t]),
        checkWorkerWakeability
      }
    })

    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatchId)
    gate.resolve({
      attached: true,
      fenced: true,
      refusal: null,
      behindPrompt: false,
      turnRunning: false
    })

    expect(await pending).toEqual({ outcome: 'skipped-closed' })
    expect(workerMessages()).toEqual([])
    expect(leadEscalations()).toEqual([])
  })
})
