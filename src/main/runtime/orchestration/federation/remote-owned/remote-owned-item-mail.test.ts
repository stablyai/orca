import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../db/orchestration-db'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { closeRemoteRunLink, openRemoteRunLink } from '../../db/remote-owned/remote-run-links'

vi.mock('../../../hosts/platform-probe/host-descriptor', async (original) => ({
  ...(await original<object>()),
  getPublishedHostDescriptor: () => ({ installationId: 'install_home' })
}))

const SERVER = {
  environmentId: 'env_g16',
  name: 'g16',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const REMOTE_DISPATCH = 'ctx_remote000001'
const REMOTE_QUESTION = 'msg_remotequestion1'
const LOCAL_CHAT = 'b1f0c2d4-0000-4000-8000-000000000001'

// The paired server is asleep: a refusal that depended on asking it could not be made at all.
describe('send about a worker or question an asleep paired server owns', () => {
  let dir: string
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let conversationId: string

  const send = (params: Record<string, unknown>) =>
    // Every CLI send carries a fresh request id, so the key alone says nothing about a retry.
    new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'send_1',
      authToken: 'local',
      method: 'orchestration.send',
      params: { from: 'term_coord', subject: 'more', body: 'more', ...params },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: randomUUID()
    })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-remote-item-mail-'))
    db = new OrchestrationDb(join(dir, 'home.db'))
    runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: {
        resolve: () => SERVER,
        list: async () => [{ environmentId: SERVER.environmentId, name: SERVER.name }],
        hasEnvironment: () => true,
        call: async () => {
          throw new Error('g16 is asleep')
        }
      }
    })
    vi.spyOn(runtime, 'readMachineName').mockReturnValue('home')
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? 'tab:leaf' : null
    )
    runtime.setOrchestrationDb(db)
    const runId = db.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab:leaf'
    }).id
    const link = openRemoteRunLink(db, runId, SERVER)
    conversationId = link.conversation_id
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_0123456789ab',
      requestKey: 'k',
      create: { spec: 'w' },
      creator: { kind: 'system' }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_0123456789ab',
      dispatchId: REMOTE_DISPATCH,
      requestKey: 'k',
      peerRunId: 'run_peer'
    })
    db.db
      .prepare(
        `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(REMOTE_QUESTION, link.conversation_id, runId, SERVER.environmentId, REMOTE_DISPATCH)
  })

  afterEach(() => {
    runtime.stopOrchestrationFederationRelay()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    [
      'a follow-up for its Dispatch',
      { to: `dispatch:${REMOTE_DISPATCH}`, type: 'dispatch', item: '2463' }
    ],
    [
      'item mail in its question thread',
      { to: 'bot:Docs', threadId: REMOTE_QUESTION, item: '2463' }
    ],
    [
      'item mail whose payload names its Dispatch',
      { to: 'bot:Docs', payload: REMOTE_DISPATCH, item: '2463' }
    ],
    [
      'a new chat in its question thread',
      { to: 'bot:Docs', type: 'handoff', threadId: REMOTE_QUESTION, chat: 'new' }
    ],
    [
      'chat mail whose payload names its Dispatch',
      { to: 'bot:Docs', payload: REMOTE_DISPATCH, chat: LOCAL_CHAT }
    ],
    ['chat mail to its Dispatch', { to: `dispatch:${REMOTE_DISPATCH}`, chat: LOCAL_CHAT }]
  ])('is refused as %s, having changed nothing', async (_form, params) => {
    const response = await send(params)

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', data: { effectsApplied: false } }
    })
    // Nor did it write here: not even the caller identity a forward would have gone out under.
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM mutation_caller_identities').get()).toEqual({
      n: 0
    })
  })

  // A send the closed link stopped here never reached the server, and the caller must be told so.
  it('reports no effects when the Run was reset before a send left', async () => {
    closeRemoteRunLink(db, conversationId, 'Run reset.')

    const response = await send({ to: `dispatch:${REMOTE_DISPATCH}` })

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'runtime_error', data: { effectsApplied: false } }
    })
  })
})
