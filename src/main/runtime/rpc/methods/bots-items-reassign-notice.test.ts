import { afterEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotItemLinkView } from '../../../../shared/bots/bot-items'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { openRemoteRunLink } from '../../orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../orchestration/db/remote-owned/remote-placements'
import { recordRemoteDispatchState } from '../../orchestration/db/remote-owned/remote-dispatch-records'
import { createOrchestrationRpcHarness } from './orchestration/rpc-test-harness'
import { reassignNoticeFields } from './bots-items-reassign-notice'

const harness = createOrchestrationRpcHarness()
afterEach(() => harness.cleanup())

function setup() {
  const { db, runtime } = harness.setup(false)
  const chatId = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
  const bot = makeTestBot({ chatSessionId: chatId })
  const writer = { bot, actor: { kind: 'bot' as const, botId: bot.id, chatId } }
  const caller = {
    address: `orca_session_id:${chatId}`,
    orcaSessionId: chatId,
    sessionId: chatId,
    terminalHandle: null,
    paneKey: null,
    workspaceId: bot.folderWorkspaceId
  }
  const owned = db.createRun({
    objective: 'own',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: chatId
  })
  const movedTo = { botId: bot.id, chatId: '22222222-2222-4222-8222-222222222222' }
  const notice = (links: BotItemLinkView[], currentChat = movedTo.chatId) =>
    reassignNoticeFields(
      { runtime, orchestrationCaller: caller },
      writer,
      { movedTo },
      { ownerBotId: bot.id, chatId: currentChat },
      links
    ).reassignNotice
  return { db, owned, chatId, notice }
}

function workingLink(
  ref: string,
  title = 'own work'
): Extract<BotItemLinkView, { kind: 'dispatch' }> {
  return {
    kind: 'dispatch',
    ref,
    state: 'working',
    title,
    latest: null,
    startedAt: null,
    settledAt: null,
    host: null,
    report: null,
    pr: null
  }
}

it('keeps a linked worker on another coordinator’s terminal out of the reassign notice', () => {
  const { db, owned, chatId, notice } = setup()
  const foreign = db.createRun({
    objective: 'other',
    coordinatorHandle: 'term_private',
    coordinatorPaneKey: 'pane_private'
  })
  const links = [owned, foreign].map((run) =>
    workingLink(
      createRootDispatch(db, db.createTask({ runId: run.id, spec: 'work' }).id, `term_${run.id}`)
        .id,
      run === foreign ? 'private title' : 'own work'
    )
  )
  const reassignNotice = notice(links)
  expect(reassignNotice?.workers).toEqual([
    {
      dispatchId: links[0]!.ref,
      state: 'working',
      title: 'own work',
      runId: owned.id,
      destination: { kind: 'chat', chatId }
    }
  ])
  const encoded = JSON.stringify(reassignNotice)
  for (const privateValue of [
    foreign.id,
    links[1]!.ref,
    'private title',
    'term_private',
    'pane_private'
  ]) {
    expect(encoded).not.toContain(privateValue)
  }
})

it('filters settlement after the link snapshot by attempt, including the newest follow-up', () => {
  const { db, owned, notice } = setup()
  const start = (followUpOf?: string) =>
    db.createStartingWorkerDispatch({
      taskId: db.createTask({ runId: owned.id, spec: 'work' }).id,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'codex' },
      followUpOf
    }).dispatch
  const first = start()
  db.completeDispatch(first.id)
  const latest = start(first.id)
  const failed = start()
  const stopped = start()
  const links = [
    { ...workingLink(first.id), latest: latest.id },
    workingLink(latest.id),
    workingLink(failed.id),
    { ...workingLink(stopped.id), state: 'unknown' as const }
  ]
  db.failDispatch(failed.id, 'fixture failure', { workerProcessExited: true })
  const retry = db.createStartingWorkerDispatch({
    taskId: failed.task_id,
    retryOf: failed.id,
    creator: { kind: 'system' },
    maxDepth: 10,
    startOptions: { agent: 'codex' }
  }).dispatch
  db.markWorkerDispatchReady(stopped.id)
  db.beginWorkerStop(stopped.id, 'fixture')
  db.settleWorkerStop(stopped.id)
  expect(notice(links)?.workers.map((w) => w.dispatchId)).toEqual([latest.id])
  expect(notice([{ ...workingLink(retry.id), state: 'unknown' }])?.workers).toMatchObject([
    { dispatchId: retry.id, state: 'unknown' }
  ])
  db.completeDispatch(latest.id)
  expect(notice(links)).toBeUndefined()
  expect(notice(links, 'another destination')).toBeUndefined()
})

it('uses the server-owned attempt’s recorded worker state when its Dispatch status disagrees', () => {
  const { db, owned, notice } = setup()
  const link = openRemoteRunLink(db, owned.id, {
    environmentId: 'server',
    name: 'Server',
    peerFingerprint: 'server',
    homePeerFingerprint: 'home',
    pairingRevision: 1
  })
  const taskId = 'task_0123456789ab'
  const dispatchId = 'ctx_0123456789ab'
  reserveRemotePlacement(db, {
    link,
    taskId,
    requestKey: 'start',
    create: { spec: 'remote work' },
    creator: { kind: 'system' }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId,
    dispatchId,
    requestKey: 'start',
    agent: 'codex',
    worktreeId: 'fixture'
  })
  const links = [workingLink(dispatchId)]
  recordRemoteDispatchState(db, dispatchId, {
    status: 'completed',
    worker_state: 'ready',
    last_failure: null,
    agent: 'codex'
  })
  expect(notice(links)?.workers.map((w) => w.dispatchId)).toEqual([dispatchId])
  recordRemoteDispatchState(db, dispatchId, {
    status: 'dispatched',
    worker_state: 'succeeded',
    last_failure: null,
    agent: 'codex'
  })
  expect(notice(links)).toBeUndefined()
})
