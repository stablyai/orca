import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../db/orchestration-db'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import { remoteForwardKey } from './remote-forward-caller'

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

/**
 * The paired server as its store sees it: it has an item 2463 of its own, another than this
 * computer's, and it keeps a receipt per forwarded request key.
 */
type ServerState = {
  /** Mail the server's item 2463 got. */
  item2463: unknown[]
  /** Outcomes the server recorded, by the forwarded request key. */
  receipts: Map<string, unknown>
  offline: boolean
}

describe('send --item about a worker or question a paired server owns', () => {
  let dir: string
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let server: ServerState

  const transport: OrchestrationEnvironmentTransport = {
    resolve: () => SERVER,
    list: async () => [{ environmentId: SERVER.environmentId, name: SERVER.name }],
    hasEnvironment: () => true,
    call: async (_selector, method, raw, _timeout, envelope) => {
      if (server.offline) {
        throw new Error('g16 is not answering')
      }
      const params: Record<string, unknown> = raw && typeof raw === 'object' ? { ...raw } : {}
      const key = envelope?.orchestrationRequestId
      let result: unknown
      if (method === 'status.get') {
        result = { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] }
      } else if (method === 'orchestration.requestShow') {
        const receipt = server.receipts.get(String(params.request))
        result = receipt ? { state: 'completed', receipt } : { state: 'absent' }
      } else if (key && server.receipts.has(key)) {
        result = server.receipts.get(key)
      } else {
        // The server's own send: the number names its item, so the mail lands there.
        if (params.item === '2463') {
          server.item2463.push(params)
        }
        result = { dispatchId: 'ctx_wrongitem0001', taskId: 'task_wrongitem001' }
        if (key) {
          server.receipts.set(key, result)
        }
      }
      return { id: method, ok: true, result, _meta: { runtimeId: 'runtime_g16' } }
    }
  }

  beforeEach(() => {
    server = { item2463: [], receipts: new Map(), offline: false }
    dir = mkdtempSync(join(tmpdir(), 'orca-remote-item-mail-'))
    db = new OrchestrationDb(join(dir, 'home.db'))
    runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    vi.spyOn(runtime, 'readMachineName').mockReturnValue('home')
    runtime.setOrchestrationDb(db)
    const runId = db.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    const link = openRemoteRunLink(db, runId, SERVER)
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

  function send(params: Record<string, unknown>, requestId?: string) {
    return new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'send_1',
      authToken: 'local',
      method: 'orchestration.send',
      params: {
        from: 'term_coord',
        subject: 'more',
        body: 'one more thing',
        item: '2463',
        ...params
      },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      ...(requestId ? { orchestrationRequestId: requestId } : {})
    })
  }

  it.each([
    ['a follow-up for its Dispatch', { to: `dispatch:${REMOTE_DISPATCH}`, type: 'dispatch' }],
    ['item mail in its question thread', { to: 'bot:Docs', threadId: REMOTE_QUESTION }],
    ['item mail whose payload names its Dispatch', { to: 'bot:Docs', payload: REMOTE_DISPATCH }]
  ])('never reaches the server as %s', async (_form, params) => {
    const response = await send(params)

    // The dispatcher answers invalid_argument with its own recovery data, so the server's state is the proof.
    expect(response).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(server.item2463).toEqual([])
    expect(getRemoteDispatch(db, 'ctx_wrongitem0001')).toBeUndefined()
  })

  it('replays a keyed retry the server already took, instead of saying nothing was sent', async () => {
    const params = { to: `dispatch:${REMOTE_DISPATCH}`, type: 'dispatch' }
    // An earlier build forwarded this request; the server ran it and kept its receipt.
    const key = remoteForwardKey(runtime, {}, 'term_coord', 'req_earlier')!.key
    server.receipts.set(key, { dispatchId: 'ctx_earlier00001', taskId: 'task_earlier0001' })

    const response = await send(params, 'req_earlier')

    expect(response).toMatchObject({ ok: true, result: { dispatchId: 'ctx_earlier00001' } })
    expect(server.item2463).toEqual([])
  })

  it("doesn't claim nothing was sent for a keyed retry the server can't account for", async () => {
    server.offline = true

    const response = await send({ to: `dispatch:${REMOTE_DISPATCH}`, type: 'dispatch' }, 'req_x')

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'retry_not_replayable', data: { requestId: 'req_x' } }
    })
    expect(response).not.toHaveProperty('error.data.effectsApplied')
  })
})
