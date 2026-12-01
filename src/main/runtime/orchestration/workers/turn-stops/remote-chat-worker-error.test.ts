import { afterEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import { chatWorkerRemoteAttachment, reportRemoteChatWorkerError } from './remote-chat-worker-error'
import type { WorkerRequestError } from './worker-turn-stop-report'

const SESSION = testOrcaSessionId('3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b')
const HANDLE = mintStructuredWorkerHandle()
const PANE = mintStructuredWorkerPaneKey(SESSION)
let db: OrchestrationDb | undefined

afterEach(() => {
  structuredWorkerIdentities.forget(HANDLE)
  db?.close()
  db = undefined
})

const requestError: WorkerRequestError = {
  text: 'The connection to the provider closed before its reply finished.',
  kind: 'providerResponseFailed',
  facts: { failureKind: 'providerResponseFailed' }
}
const request: StructuredAgentSessionRequestFailure = {
  sessionId: SESSION,
  agent: 'codex',
  kind: 'turn',
  id: 'turn-a',
  outcome: 'failure',
  read: async () => null
}

function pairedChatWorker() {
  const database = new OrchestrationDb(':memory:')
  db = database
  database.createRemoteDispatchAttachment({
    dispatchId: 'dsp_remote',
    taskId: 'task_remote',
    homePeerFingerprint: 'peer-home',
    protocolVersion: 99,
    runtimeEpoch: 'epoch-1',
    mutationReceipt: {
      callerFingerprint: 'peer-home',
      requestId: 'req-1',
      method: 'attach',
      payloadHash: 'hash'
    }
  })
  database.prepareRemoteAttachmentAuthority({
    dispatchId: 'dsp_remote',
    paneKey: PANE,
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    worktreeId: 'wt-1',
    terminalHandle: HANDLE,
    setupState: 'not_applicable',
    effects: []
  })
  database.recordRemoteAttachmentStage({ dispatchId: 'dsp_remote', stage: 'ready', state: 'ready' })
  structuredWorkerIdentities.register({
    handle: HANDLE,
    sessionId: SESSION,
    agent: 'codex',
    paneKey: PANE,
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    worktreeId: 'wt-1',
    hostScope: { kind: 'local', hostId: 'local' }
  })
  const deps = { getDb: () => database, notify: () => {}, isWaitingForMail: () => false }
  const relayed = () =>
    database.listFederationRelay({
      dispatchId: 'dsp_remote',
      direction: 'to_home',
      afterSequence: 0
    })
  const report = (seen: number | undefined) =>
    reportRemoteChatWorkerError(database, request, chatWorkerRemoteAttachment(SESSION, database)!, {
      requestError,
      turnFailure: { turnKey: `${SESSION}:turn-a`, requestError },
      seen,
      deps
    })
  return { database, deps, relayed, report }
}

it("settles a paired chat's failed turn at its Run home whether or not its provider process stays attached", () => {
  const { database, deps, relayed, report } = pairedChatWorker()
  observeChatWorkerWorking(SESSION, deps)
  report(readWorkerPresence(database, 'dsp_remote')?.generation)

  expect(relayed()).toMatchObject([{ kind: 'worker_done' }])
})

it("ignores a paired chat's failure read after a newer turn began", () => {
  const { database, deps, relayed, report } = pairedChatWorker()
  observeChatWorkerWorking(SESSION, deps)
  const seen = readWorkerPresence(database, 'dsp_remote')?.generation
  observeChatWorkerWorking(SESSION, deps)
  report(seen)

  expect(relayed()).toEqual([])
  expect(readWorkerPresence(database, 'dsp_remote')?.presence).toBe('working')
})
