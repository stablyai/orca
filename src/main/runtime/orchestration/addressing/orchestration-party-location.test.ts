import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { importRemoteOwnedItem } from '../db/remote-owned/remote-owned-import'
import { openRemoteRunLink } from '../db/remote-owned/remote-run-links'
import { createRootDispatch } from '../db/root-dispatch-test-fixture'
import '../db/contract-constants'
import '../db/messages/mailbox-routing-page'
import '../db/dispatch-row-writer'
import '../db/attempt-outcome-projection'
import { locateOrchestrationParty } from './orchestration-party-location'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('locates a starting worker at its placed terminal before hand-over binds its assignee', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-party-location-'))
  dirs.push(dir)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'slow start' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  db.recordWorkerStage({
    dispatchId: dispatch.id,
    stage: 'terminal_readying',
    worktreeId: 'repo::worker',
    terminalHandle: 'term_starting'
  })
  const locate = () =>
    locateOrchestrationParty(`dispatch:${dispatch.id}`, {
      db,
      records: null,
      terminalPaneKey: (handle) => (handle === 'term_starting' ? 'tab_1:pane' : null),
      terminalHandleForPaneKey: () => null
    })
  expect(locate()).toEqual({ location: { kind: 'terminal', handle: 'term_starting' } })
  // A start that failed before hand-over never ran there, so the placed terminal no longer names it.
  db.failWorkerStart(dispatch.id, 'agent_readiness', 'never ready')
  expect(locate()).toEqual({ location: null })
  db.close()
})

it('routes only matching mail senders to their server, where the same mail resolves locally', () => {
  const home = new OrchestrationDb(':memory:')
  const server = new OrchestrationDb(':memory:')
  onTestFinished(() => {
    home.close()
    server.close()
  })
  const link = openRemoteRunLink(home, 'run_legacy_local', {
    environmentId: 'env_server',
    name: 'Server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home'
  })
  const runId = server.admitPeerRun({
    peerFingerprint: 'fp_home',
    peerRun: { runId: link.run_id, conversationId: link.conversation_id, label: 'home' }
  }).run_id
  function send(from: string) {
    const task = server.createTask({ runId, spec: 'Review' })
    const dispatch = createRootDispatch(server, task.id, from)
    return server.insertMessage({
      from,
      to: `run:${runId}`,
      runId,
      type: 'status',
      subject: 'Review',
      senderDispatchId: dispatch.id
    }).id
  }
  const worker = 'structworker_11111111-1111-4111-8111-111111111111'
  const chat = 'orca_session_id:22222222-2222-4222-8222-222222222222'
  const workerMail = send(worker)
  const terminalMail = send('term_worker')
  const chatMail = send(chat)
  for (const item of server.listPendingFederationRelay(link.conversation_id, 'to_home')) {
    importRemoteOwnedItem(home, link, {
      ...item,
      conversationId: link.conversation_id,
      messageId: item.message_id
    })
  }
  const deps = {
    db: home,
    records: { getRecord: () => null, listRecords: () => [] },
    terminalPaneKey: () => null,
    terminalHandleForPaneKey: () => null
  }
  const paired = { location: null, pairedServer: 'env_server' }
  expect(locateOrchestrationParty(worker, deps, [workerMail])).toEqual(paired)
  expect(locateOrchestrationParty('term_worker', deps, [terminalMail])).toEqual(paired)
  expect(locateOrchestrationParty(chat, deps, [workerMail, chatMail])).toEqual(paired)
  expect(locateOrchestrationParty(chat, deps, [workerMail])).toEqual({
    location: null,
    lost: 'chat'
  })

  const local = { ...deps, db: server }
  expect(
    locateOrchestrationParty('term_worker', { ...local, terminalPaneKey: () => 'tab:leaf' }, [
      terminalMail
    ])
  ).toEqual({ location: { kind: 'terminal', handle: 'term_worker' } })
  expect(locateOrchestrationParty('term_worker', local, [terminalMail])).toEqual({
    location: null,
    lost: 'terminal'
  })
  expect(locateOrchestrationParty(chat, local, [chatMail])).toEqual({
    location: null,
    lost: 'chat'
  })
})

it('routes federated chat and unlocated workers to their paired server while keeping remote terminals', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'paired worker' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      federation: {
        environmentId: 'env_exact',
        environmentName: 'Same name',
        peerFingerprint: 'peer_exact',
        protocolVersion: 3
      }
    })
    const mail = db.insertMessage({
      from: 'term_remote',
      to: 'run:run_legacy_local',
      runId: 'run_legacy_local',
      type: 'status',
      subject: 'Review',
      senderDispatchId: dispatch.id
    })
    const locate = (address = `dispatch:${dispatch.id}`) =>
      locateOrchestrationParty(
        address,
        {
          db,
          records: null,
          terminalPaneKey: () => 'local_same_name:pane',
          terminalHandleForPaneKey: () => null
        },
        [mail.id]
      )

    for (const handle of [null, 'structworker_exact', 'orca_session_id:session-exact']) {
      db.db
        .prepare('UPDATE federated_dispatches SET remote_terminal_handle = ? WHERE dispatch_id = ?')
        .run(handle, dispatch.id)
      db.db
        .prepare('UPDATE worker_dispatches SET agent_terminal_handle = ? WHERE dispatch_id = ?')
        .run(handle, dispatch.id)
      expect(locate()).toEqual({ location: null, pairedServer: 'env_exact' })
    }

    db.db
      .prepare('UPDATE federated_dispatches SET remote_terminal_handle = ? WHERE dispatch_id = ?')
      .run('term_remote', dispatch.id)
    db.db
      .prepare('UPDATE worker_dispatches SET agent_terminal_handle = ? WHERE dispatch_id = ?')
      .run('term_remote', dispatch.id)
    const terminal = {
      location: { kind: 'terminal', handle: 'term_remote', environmentId: 'env_exact' }
    }
    expect(locate()).toEqual(terminal)
    expect(locate('term_remote')).toEqual(terminal)
  } finally {
    db.close()
  }
})
