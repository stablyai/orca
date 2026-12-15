import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { mailRoot } from '../../../../../bots/bot-group-mail-root'
import {
  narrowGroupMailBatch,
  reserveGroupMailTurn
} from '../../../../../bots/bot-group-peer-requests'
import { runtimeBotGroups } from '../../../../../bots/bot-group-runtime'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/federation/environment-transport'
import type { RpcContext } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_REPLY_METHOD } from '../messaging/reply-method'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { botChat, receiveBotHomeMail } from './sending-bot-turn.test-fixture'

const CHAT_ON_B = 'orca_session_id:22222222-2222-4222-8222-222222222222'

type Side = { db: OrchestrationDb; runtime: OrcaRuntimeService; dispatcher: RpcDispatcher }

describe('cross-machine peer replies for bot group members', () => {
  let dir: string
  let a: Side
  let b: Side

  function openSide(name: string, machine: string, transport?: OrchestrationEnvironmentTransport) {
    const db = new OrchestrationDb(join(dir, `${name}.db`))
    const runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    vi.spyOn(runtime, 'readMachineName').mockReturnValue(machine)
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(null)
    runtime.setOrchestrationDb(db)
    return {
      db,
      runtime,
      dispatcher: new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    }
  }

  const transport: OrchestrationEnvironmentTransport = {
    resolve: () => ({
      environmentId: 'env_b',
      name: 'devB',
      peerFingerprint: 'fingerprint_b',
      homePeerFingerprint: 'fingerprint_a'
    }),
    hasEnvironment: () => true,
    call: async (_selector, method, params) => {
      if (method === 'status.get') {
        const status = b.runtime.getStatus()
        return {
          id: 'status',
          ok: true,
          result: { ...status, capabilities: status.capabilities ?? [] },
          _meta: { runtimeId: b.runtime.getRuntimeId() }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      return (await b.dispatcher.dispatch(
        {
          id: `from_a_${method}`,
          authToken: 'a-device-token',
          method,
          params,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
        },
        {
          authenticatedCallerFingerprint: 'fingerprint_a',
          pairedDeviceId: 'device_a',
          clientKind: 'runtime'
        }
      )) as RuntimeRpcResponse<unknown>
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-peer-mail-group-'))
    b = openSide('b', 'Build Box')
    a = openSide('a', "Jinwoo's Mac", transport)
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    a.runtime.stopOrchestrationFederationRelay()
    b.runtime.stopOrchestrationFederationRelay()
    a.db.close()
    b.db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('binds a group member cross-machine ask to its room turn so the pulled reply passes group narrowing', async () => {
    const groupSessionId = testOrcaSessionId(
      'bot-group-member-f76d45a0-bb2f-49e8-a2b1-6614ea1ae48c'
    )
    const groupAddress = `orca_session_id:${groupSessionId}`
    const sender = botChat('Scout', groupSessionId)
    receiveBotHomeMail(b.runtime, botChat('Docs', CHAT_ON_B.slice('orca_session_id:'.length)), {
      others: [sender.record]
    })
    vi.spyOn(a.runtime.bots, 'list').mockReturnValue([sender.bot])
    vi.spyOn(a.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
    vi.spyOn(a.runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const groups = runtimeBotGroups(a.runtime)
    groups.store.put({
      id: 'room-1',
      name: 'Release',
      hostId: 'local',
      revision: 1,
      folder: '/work/release',
      folderWorkspaceId: 'folder:release',
      createdAt: 0,
      members: [{ botId: sender.bot.id, sessionId: groupSessionId }],
      replyMode: { kind: 'all' }
    })
    groups.store.append({
      id: 'post-1',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'Ask Docs on B for the spec',
      createdAt: 0,
      turns: [
        {
          operationId: 'op-room-1',
          botId: sender.bot.id,
          botName: sender.bot.name,
          avatar: null,
          agent: 'codex',
          sessionId: groupSessionId
        }
      ]
    })
    vi.spyOn(groups, 'captureLiveOperation').mockResolvedValue('op-room-1')
    const run = a.db.createRun({
      objective: 'Older run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: groupSessionId
    })
    const send = ORCHESTRATION_METHODS.find((method) => method.name === 'orchestration.send')!
    const sendContext = {
      runtime: a.runtime,
      orchestrationCaller: {
        address: groupAddress,
        terminalHandle: null,
        orcaSessionId: groupSessionId,
        sessionId: groupSessionId,
        paneKey: null
      }
    }
    await send.handler(
      { from: groupAddress, on: 'devB', to: 'bot:Docs', subject: 'Need spec', type: 'question' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      sendContext as unknown as RpcContext
    )
    const [askOnB] = b.db.getUnreadMessages(CHAT_ON_B)
    expect(askOnB).toBeDefined()
    expect(groups.store.peerMailOperation(askOnB!.id)).toBe('op-room-1')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    const replyCaller = {
      address: CHAT_ON_B,
      terminalHandle: null,
      orcaSessionId: CHAT_ON_B.slice('orca_session_id:'.length),
      paneKey: null
    } as unknown as OrchestrationSessionCaller
    await ORCHESTRATION_REPLY_METHOD.handler(
      { id: askOnB!.id, body: 'Spec ready.' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      { runtime: b.runtime, orchestrationCaller: replyCaller } as RpcContext
    )

    a.runtime.ensureOrchestrationFederationRelay()
    await vi.waitFor(() =>
      expect(a.db.getUnreadMessages(`run:${run.id}`).map((message) => message.body)).toEqual([
        'Spec ready.'
      ])
    )
    const [replyOnA] = a.db.getUnreadMessages(`run:${run.id}`)
    expect(narrowGroupMailBatch(groups, groupSessionId, [replyOnA!]).messages).toEqual([replyOnA])
    const member = groups.store.memberOf(groupSessionId)!.member
    expect(mailRoot(groups, 'room-1', member, replyOnA!)?.rootRequestId).toBe('post-1')

    // The answer arrives as plain status mail; its wake still posts the follow-up where it finishes.
    expect(replyOnA!.type).toBe('status')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: groupSessionId,
      operationId: 'op-wake',
      body: {
        from: { orchestration: { message: 'mail-notice', messages: [{ messageId: replyOnA!.id }] } }
      }
    } as never)
    expect(groups.store.operationMessage('op-wake')).toMatchObject({
      rootRequestId: 'post-1',
      mailFollowUp: true
    })
  })
})
