// Real paired-computer wiring for self-chat request forwarding: a question from server A lands on
// agent B's main chat on server B, main chat forwards it to a second chat of B, and B's second chat
// answers directly (or via reply to the forward id), relaying the answer back to A on server A.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { sessionMailTaker } from '../../../../orchestration/db/messages/mail-taker'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/federation/environment-transport'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcContext } from '../../../core'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { ORCHESTRATION_REPLY_METHOD } from '../messaging/reply-method'
import { botChat, receiveBotHomeMail } from './sending-bot-turn.test-fixture'

vi.mock(
  '../../../../orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)

const CHAT_ON_A = 'orca_session_id:11111111-1111-4111-8111-111111111111'
const HOME_ON_B = '22222222-2222-4222-8222-222222222222'
const OTHER_ON_B = '33333333-3333-4333-8333-333333333333'

type Side = { db: OrchestrationDb; runtime: OrcaRuntimeService; dispatcher: RpcDispatcher }

describe('paired-computer self-chat request forwarding', () => {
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
      environmentId: 'env_beta',
      name: 'betaBox',
      peerFingerprint: 'fp_beta',
      homePeerFingerprint: 'fp_alpha'
    }),
    hasEnvironment: () => true,
    call: async (_selector, method, params) => {
      if (method === 'status.get') {
        const status = b.runtime.getStatus()
        return {
          id: 'status',
          ok: true,
          result: status,
          _meta: { runtimeId: b.runtime.getRuntimeId() }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double returning the dispatched RPC response.
      return (await b.dispatcher.dispatch(
        {
          id: `from_a_${method}`,
          authToken: 'alpha-token',
          method,
          params,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
        },
        {
          authenticatedCallerFingerprint: 'fp_alpha',
          pairedDeviceId: 'device_alpha',
          clientKind: 'runtime'
        }
      )) as RuntimeRpcResponse<unknown>
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-peer-self-forward-'))
    b = openSide('b', 'Beta Box')
    a = openSide('a', 'Alpha Laptop', transport)
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    a.runtime.stopOrchestrationFederationRelay()
    b.runtime.stopOrchestrationFederationRelay()
    a.db.close()
    b.db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('forwards a paired question to another chat on the receiving computer and relays its redirected reply back to the asker', async () => {
    const docsHome = botChat('Docs', HOME_ON_B)
    const otherSaved = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: OTHER_ON_B })
    )
    const otherRecord = agentSessionConversationView({
      ...otherSaved,
      location: {
        ...otherSaved.location,
        workspaceId: folderWorkspaceKey(docsHome.bot.folderWorkspaceId)
      }
    })
    receiveBotHomeMail(b.runtime, docsHome, { others: [otherRecord] })

    const { conversation_id } = a.db.openHomePeerMailConversation({
      environmentId: 'env_beta',
      peerFingerprint: 'fp_beta',
      localParty: CHAT_ON_A,
      localPaneKey: null
    })
    const delivered = await transport.call('betaBox', 'orchestration.peerMailDeliver', {
      conversationId: conversation_id,
      messageId: 'msg_aaaaaaaaaaaa',
      to: 'bot:Docs',
      senderLabel: `${CHAT_ON_A} on Alpha Laptop`,
      subject: 'Review paired spec',
      type: 'question',
      sender: {
        name: 'Scout',
        computer: 'Alpha Laptop',
        bot: { id: 'remote-scout', name: 'Scout', avatar: null }
      }
    })
    expect(delivered).toMatchObject({ ok: true })

    const [original] = b.db.getUnreadMessages(`orca_session_id:${HOME_ON_B}`)
    expect(original).toBeDefined()
    b.db.markAsRead([original!.id], sessionMailTaker(HOME_ON_B))

    const send = ORCHESTRATION_METHODS.find((method) => method.name === 'orchestration.send')!
    const homeCtx = {
      runtime: b.runtime,
      orchestrationCaller: {
        address: `orca_session_id:${HOME_ON_B}`,
        terminalHandle: null,
        orcaSessionId: HOME_ON_B,
        sessionId: HOME_ON_B,
        paneKey: null
      }
    }
    const fwdReceipt = JSON.parse(
      JSON.stringify(
        await send.handler(
          {
            from: `orca_session_id:${HOME_ON_B}`,
            to: 'bot:Docs',
            chat: OTHER_ON_B,
            type: 'handoff',
            subject: 'Side chat review',
            forQuestion: original!.id
          },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double carrying only fields send reads.
          homeCtx as unknown as RpcContext
        )
      )
    )
    const forwardId: string = fwdReceipt.message.id
    const fwdMsg = b.db.getMessageById(forwardId)!
    expect(JSON.parse(fwdMsg.payload!).botRequest).toMatchObject({
      from: 'Scout on Alpha Laptop',
      answer: expect.stringContaining(`--id ${original!.id}`)
    })

    // Side chat takes the forward and replies to the forward id -> redirected over peer mail to A.
    b.db.markAsRead([forwardId], sessionMailTaker(OTHER_ON_B))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double carrying only fields reply reads.
    const otherCaller = {
      address: `orca_session_id:${OTHER_ON_B}`,
      terminalHandle: null,
      orcaSessionId: OTHER_ON_B,
      paneKey: null
    } as unknown as OrchestrationSessionCaller
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double carrying only runtime and caller.
    await ORCHESTRATION_REPLY_METHOD.handler({ id: forwardId, body: 'Checked from side chat.' }, {
      runtime: b.runtime,
      orchestrationCaller: otherCaller
    } as RpcContext)

    a.runtime.ensureOrchestrationFederationRelay()
    await vi.waitFor(() =>
      expect(a.db.getUnreadMessages(CHAT_ON_A)).toMatchObject([
        { body: 'Checked from side chat.', to_handle: CHAT_ON_A, reply_to: original!.id }
      ])
    )
    expect(b.db.getBotRequestOutcome(original!.id)).toBe('answered')
    expect(b.db.getBotRequestOutcome(forwardId)).toBe('answered')
    expect(b.db.getUnreadMessages(`orca_session_id:${HOME_ON_B}`)).toEqual([])
  })
})
