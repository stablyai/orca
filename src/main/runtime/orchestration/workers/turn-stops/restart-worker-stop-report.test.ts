import { expect, it, onTestFinished, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  readWorkerPresence,
  writeWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { observeWorker } from './worker-presence-report'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import {
  reportWorkerStopsAcrossRestart,
  type RestartWorkerStopReportDeps
} from './restart-worker-stop-report'

function interruptedWorkers(count: number) {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const run = db.runs.createRun({
    objective: 'recover work',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
  })
  const task = () => db.tasks.createTask({ spec: 'work', runId: run.id }).id
  const cutByLastRun = new Set<string>()
  for (let i = 0; i < count; i++) {
    const id = testOrcaSessionId(`7a1c3e55-2b8d-4f90-9c16-${String(i).padStart(12, '0')}`)
    cutByLastRun.add(id)
    createRootDispatch(db, task(), formatOrcaSessionAddress(id))
  }
  const chats: NonNullable<RestartWorkerStopReportDeps['chats']> = {
    cutByLastRun,
    lineageRoot: (id) => id,
    open: async () => {},
    lastOutput: () => undefined,
    offeredCuts: async () => new Map(),
    cutOf: async (id) => ({ cause: 'crash', turnId: id })
  }
  const deps: RestartWorkerStopReportDeps = {
    db,
    reportDeps: { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
    reportRestingPane: async () => {},
    reportUnconfirmedStart: async () => {},
    chats
  }
  return {
    db,
    task,
    deps,
    chats,
    mail: () => db.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])
  }
}

function pairedChatWorker(
  db: OrchestrationDb,
  taskId: string,
  dispatchId: string,
  sessionId: string
) {
  db.remoteAttachments.createRemoteDispatchAttachment({
    dispatchId,
    taskId,
    homePeerFingerprint: 'peer',
    protocolVersion: 99,
    runtimeEpoch: 'epoch',
    mutationReceipt: {
      callerFingerprint: 'peer',
      requestId: dispatchId,
      method: 'attach',
      payloadHash: 'hash'
    }
  })
  db.remoteAuthority.prepareRemoteAttachmentAuthority({
    dispatchId,
    terminalHandle: mintStructuredWorkerHandle(),
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    worktreeId: 'w',
    effects: [],
    setupState: 'not_applicable'
  })
  db.remoteAttachments.recordRemoteAttachmentStage({ dispatchId, stage: 'ready', state: 'ready' })
}

it('reports other local cuts while four chat opens are blocked', async () => {
  const { deps, mail } = interruptedWorkers(8)
  const gate = Promise.withResolvers<void>()
  let started = 0
  deps.chats!.open = async () => {
    if (++started <= 4) {
      await gate.promise
    }
  }
  const pass = reportWorkerStopsAcrossRestart(deps)
  try {
    await vi.waitFor(() => expect(mail()).toHaveLength(4))
  } finally {
    gate.resolve()
    await pass
  }
  expect(mail()).toHaveLength(8)
})

it('keeps earlier chat and pane visits when a later database read fails', async () => {
  const { db, task, deps, mail } = interruptedWorkers(2)
  const pane = 'tab_worker:22222222-2222-4222-8222-222222222222'
  const terminal = createRootDispatch(db, task(), 'term_worker', pane)
  writeWorkerPresence(db, terminal.id, {
    presence: 'resting',
    generation: 1,
    fence: 'rest',
    report: JSON.stringify({ from: 'term_worker', reason: 'finished', legacyStopKey: 'rest' }),
    reportedGeneration: null,
    reportedMailCount: null
  })
  const panes: string[] = []
  deps.reportRestingPane = async (key) => {
    panes.push(key)
  }
  deps.armBackgroundWait = () => {
    throw new Error('database is locked')
  }
  await expect(reportWorkerStopsAcrossRestart(deps)).rejects.toThrow('database is locked')
  await vi.waitFor(() => expect(mail()).toHaveLength(2))
  expect(panes).toEqual([pane])
})

it('sends a paired chat worker stored report while four other paired chat opens hang', async () => {
  const { db, task, deps, chats } = interruptedWorkers(0)
  const hanging = new Set<string>()
  for (let i = 0; i < 4; i++) {
    const id = testOrcaSessionId(`8b2d4f66-3c9e-4a01-8d27-${String(i).padStart(12, '0')}`)
    hanging.add(id)
    pairedChatWorker(db, task(), `remote-hang-${i}`, id)
  }
  const owedSession = testOrcaSessionId('8b2d4f66-3c9e-4a01-8d27-000000000009')
  const owedDispatch = 'remote-owed'
  pairedChatWorker(db, task(), owedDispatch, owedSession)
  writeWorkerPresence(db, owedDispatch, {
    presence: 'resting',
    generation: 1,
    fence: 'rest',
    report: JSON.stringify({ from: 'x', reason: 'errored', legacyStopKey: 'rest' }),
    reportedGeneration: null,
    reportedMailCount: null
  })
  const gate = Promise.withResolvers<void>()
  let hungOpens = 0
  chats.stoppedTurn = async () => undefined
  chats.releasedChat = async (id) => id
  chats.open = async (id) => {
    if (hanging.has(id)) {
      hungOpens++
      await gate.promise
    }
  }
  const pass = reportWorkerStopsAcrossRestart(deps)
  try {
    await vi.waitFor(() => {
      expect(hungOpens).toBe(4)
      expect(
        db.relayReports.listFederationRelay({
          dispatchId: owedDispatch,
          direction: 'to_home',
          afterSequence: 0
        })
      ).toHaveLength(1)
    })
  } finally {
    gate.resolve()
    await pass
  }
})

it('still reports local workers when reading ready paired workers throws', async () => {
  const { db, task, deps, mail } = interruptedWorkers(2)
  const pane = 'tab_worker:33333333-3333-4333-8333-333333333333'
  createRootDispatch(db, task(), 'term_worker', pane)
  const panes: string[] = []
  deps.reportRestingPane = async (key) => {
    panes.push(key)
  }
  const prepare = db.db.prepare.bind(db.db)
  vi.spyOn(db.db, 'prepare').mockImplementation((sql) => {
    if (/FROM remote_dispatch_attachments\s+WHERE state = 'ready'/.test(sql)) {
      throw new Error('database is locked')
    }
    return prepare(sql)
  })
  await expect(reportWorkerStopsAcrossRestart(deps)).rejects.toThrow('database is locked')
  await vi.waitFor(() => {
    expect(mail()).toHaveLength(2)
    expect(panes).toEqual([pane])
  })
})

it('sends an undecided chat turn-end stop once across a restart, including rests from the previous format', async () => {
  const { db, task, deps, mail } = interruptedWorkers(0)
  const newChatId = testOrcaSessionId('9c1d4f77-3a2b-4c5d-8e6f-000000000001')
  const newChatAddr = formatOrcaSessionAddress(newChatId)
  const newChatDispatch = createRootDispatch(db, task(), newChatAddr)
  const fullText = `Full restart message. ${'Details preserved across restart. '.repeat(10)}TAIL_OK`
  // Worker replied before stopping, and a mail wait held the rest undecided across the restart.
  db.messages.insertMessage({
    from: `dispatch:${newChatDispatch.id}`,
    to: `run:${newChatDispatch.run_id}`,
    subject: 'Replied',
    type: 'status',
    runId: newChatDispatch.run_id
  })
  expect(
    observeWorker(
      db,
      { kind: 'local', dispatch: newChatDispatch },
      {
        presence: 'at-rest',
        fence: 'turn:restart-new',
        legacyStopKey: 'turn:restart-new',
        rest: {
          from: newChatAddr,
          reason: 'finished',
          chat: true,
          mailTaken: 0,
          turnStartedAt: Date.now() - 5_000,
          lastOutput: fullText
        }
      },
      { ...deps.reportDeps, isWaitingForMail: () => true }
    )
  ).toBe(false)
  const savedByThisVersion = JSON.parse(readWorkerPresence(db, newChatDispatch.id)?.report ?? '{}')
  expect(savedByThisVersion).toMatchObject({
    from: newChatAddr,
    reason: 'finished',
    chat: true,
    lastOutput: fullText,
    legacyStopKey: 'turn:restart-new'
  })

  // Saved rest written by the last stable version (no `chat` property).
  const legacyChatId = testOrcaSessionId('9c1d4f77-3a2b-4c5d-8e6f-000000000002')
  const legacyChatAddr = formatOrcaSessionAddress(legacyChatId)
  const legacyDispatch = createRootDispatch(db, task(), legacyChatAddr)
  writeWorkerPresence(db, legacyDispatch.id, {
    presence: 'resting',
    generation: 1,
    fence: 'turn:restart-legacy',
    report: JSON.stringify({
      from: legacyChatAddr,
      reason: 'finished',
      mailTaken: 0,
      lastOutput: 'Legacy preview text',
      legacyStopKey: 'turn:restart-legacy'
    }),
    reportedGeneration: null,
    reportedMailCount: null
  })

  await reportWorkerStopsAcrossRestart(deps)
  await reportWorkerStopsAcrossRestart(deps)

  const sent = mail()
  expect(sent).toHaveLength(2)
  const newSent = sent.find((m) => m.from_handle === newChatAddr)
  const legacySent = sent.find((m) => m.from_handle === legacyChatAddr)
  expect(newSent?.subject).toBe('Worker ended its turn')
  expect(newSent?.body).toContain(fullText)
  expect(legacySent?.body).toContain('Legacy preview text')
})
