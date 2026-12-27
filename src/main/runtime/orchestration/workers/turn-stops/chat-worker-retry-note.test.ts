import { expect, it, onTestFinished } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { OrchestrationDb } from '../../db/orchestration-db'
import { remoteDispatchProgress } from '../../db/remote-owned/remote-dispatch-progress'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'

const SESSION = testOrcaSessionId('3c9e1a70-5b2d-4e86-8f14-6a7d0c2b9e53')
const TASK = 'task_0123456789ab'
const SERVER = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const RETRY: AgentJournalItemBody = {
  kind: 'status',
  tone: 'warning',
  ...agentSessionFailureWords(agentSessionFailureFact('providerRetrying'), {
    agentName: 'Claude',
    surface: 'row'
  })
}
const RETRY_NOTE = 'Retrying the model API: Claude hit a temporary problem and is retrying.'

// #59387: a recovered retry stayed as the worker's progress, here and on a paired coordinator.
it('drops a retry note once the model answers, but never the worker’s own note', () => {
  const home = new OrchestrationDb(':memory:')
  const server = new OrchestrationDb(':memory:')
  const homeRunId = home.runs.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  }).id
  const link = openRemoteRunLink(home, homeRunId, SERVER)
  reserveRemotePlacement(home, {
    link,
    taskId: TASK,
    requestKey: 'start-key',
    create: { spec: 'work' },
    creator: { kind: 'system' }
  })
  const peerRunId = server.peerRuns.admitPeerRun({
    peerFingerprint: 'fp_home',
    peerRun: { runId: homeRunId, conversationId: link.conversation_id, label: 'home' }
  }).run_id
  server.tasks.createTask({ id: TASK, spec: 'work', runId: peerRunId })
  const dispatchId = createRootDispatch(server, TASK, formatOrcaSessionAddress(SESSION)).id
  recordRemoteStart(home, {
    conversationId: link.conversation_id,
    taskId: TASK,
    dispatchId,
    requestKey: 'start-key',
    peerRunId
  })
  const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
  const watch = new ChatWorkerModelWait(
    { getDb: () => server, notify: () => {}, isWaitingForMail: () => false },
    {
      observe: (_sessionId, listener) => {
        feed.onItems = listener
        return () => {}
      }
    }
  )
  onTestFinished(() => {
    watch.dispose()
    server.close()
    home.close()
  })
  let sequence = 0
  const publish = (body: AgentJournalItemBody) => {
    sequence += 1
    feed.onItems?.([{ itemId: `item-${sequence}`, body, revision: 1, sequence, observedAt: 1 }])
  }
  const notes = () => {
    const items = server.relayAcks.listPendingFederationRelay(link.conversation_id, 'to_home')
    for (const { sequence: at, message_id: messageId, kind, payload } of items) {
      importRemoteOwnedItem(home, remoteServerPin(SERVER), {
        sequence: at,
        messageId,
        kind,
        payload,
        conversationId: link.conversation_id
      })
    }
    server.relayAcks.acknowledgeFederationRelay({
      dispatchId: link.conversation_id,
      direction: 'to_home',
      throughSequence: items.at(-1)?.sequence ?? 0
    })
    const remote = getRemoteDispatch(home, dispatchId)
    return {
      server: server.dispatches.getDispatchContextById(dispatchId)?.progress_note ?? null,
      home: (remote && remoteDispatchProgress(remote)?.note) ?? null
    }
  }
  const answer: AgentJournalItemBody = { kind: 'message', role: 'assistant', blocks: [] }

  watch.observe(SESSION, 'working')
  publish(RETRY)
  publish({ kind: 'message', role: 'user', blocks: [] })
  expect(notes()).toEqual({ server: RETRY_NOTE, home: RETRY_NOTE })
  publish(answer)
  expect(notes()).toEqual({ server: null, home: null })

  // A later retry of the same turn is recorded again, and a turn that rests ends it.
  publish(RETRY)
  expect(notes()).toEqual({ server: RETRY_NOTE, home: RETRY_NOTE })
  watch.observe(SESSION, 'idle')
  expect(notes()).toEqual({ server: null, home: null })

  watch.observe(SESSION, 'working')
  publish(RETRY)
  server.workerProgress.recordWorkerProgress({ dispatchId, note: 'halfway' })
  publish(answer)
  expect(notes()).toEqual({ server: 'halfway', home: 'halfway' })

  // A later retry of the same turn only covers the worker's note while it lasts.
  publish(RETRY)
  expect(notes()).toEqual({ server: RETRY_NOTE, home: RETRY_NOTE })
  publish(answer)
  expect(notes()).toEqual({ server: 'halfway', home: 'halfway' })
})
