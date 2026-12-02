import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { botChat, receiveBotHomeMail } from './sending-bot-turn.test-fixture'
import {
  hasOpenBotRequestDelegation,
  linkBotRequestDelegation
} from '../../../../orchestration/db/bot-requests/bot-request-delegations'
import { deliverTrackedPeerBotRequest } from '../../../../orchestration/federation/peer-mail/peer-bot-request-delivery'

const HOME = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const CLOSED = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')

let dir: string
let db: OrchestrationDb
let runtime: OrcaRuntimeService

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-peer-closed-chat-'))
  db = new OrchestrationDb(join(dir, 'b.db'))
  runtime = new OrcaRuntimeService(null)
  runtime.setOrchestrationDb(db)
  receiveBotHomeMail(runtime, botChat('Docs', HOME), {
    others: [botChat('Docs', CLOSED).record],
    retired: CLOSED
  })
})

it('releases the upstream request when the receiver reset an admitted child before replay', async () => {
  const senderDb = new OrchestrationDb(':memory:')
  try {
    const parent = senderDb.admitBotRequest({
      rootKey: 'parent',
      fromBotId: null,
      toBotId: 'caller',
      purpose: 'handoff',
      depth: 1,
      record: '{}',
      message: { from: 'upstream', to: 'caller', subject: 'Parent', type: 'handoff' }
    })
    if (parent.kind !== 'sent') {
      throw new Error('Expected a new parent request')
    }
    const server = { environmentId: 'env_b', name: 'B', peerFingerprint: 'fingerprint_a' }
    const conversation = senderDb.openHomePeerMailConversation({
      ...server,
      localParty: 'caller',
      localPaneKey: null
    })
    const message = {
      id: 'msg_cccccccccccc',
      to: 'bot:Docs',
      senderLabel: 'Caller on A',
      subject: 'Child',
      type: 'handoff' as const,
      sender: { name: 'Caller', computer: 'A' }
    }
    linkBotRequestDelegation(
      senderDb,
      message.id,
      { id: parent.message.id, taker: 'session:caller' },
      {
        conversationId: conversation.conversation_id,
        delivery: JSON.stringify(message),
        retryAt: 0
      }
    )
    const receiver = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    let loseAcknowledgment = true
    const sender = {
      callOrchestrationWorkerServer: async (_server: string, method: string, params: unknown) => {
        const response = await receiver.dispatch(
          {
            id: 'from_a',
            authToken: 'a-device-token',
            method,
            params,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
          },
          {
            authenticatedCallerFingerprint: server.peerFingerprint,
            pairedDeviceId: 'device_a',
            clientKind: 'runtime'
          }
        )
        if (!response.ok) {
          throw new Error(response.error.message)
        }
        if (loseAcknowledgment) {
          throw new Error('Acknowledgment lost')
        }
        return response.result
      }
    }
    const send = () => deliverTrackedPeerBotRequest(sender, senderDb, server, conversation, message)
    await expect(send()).rejects.toThrow('Acknowledgment lost')
    expect(db.getMessageById(message.id)).toBeDefined()
    expect(hasOpenBotRequestDelegation(senderDb, parent.message.id)).toBe(true)

    db.resetMessages()
    loseAcknowledgment = false

    await expect(send()).resolves.toMatchObject({ botRequest: false })
    expect(db.getMessageById(message.id)).toBeUndefined()
    expect(hasOpenBotRequestDelegation(senderDb, parent.message.id)).toBe(false)
    expect(
      senderDb.db
        .prepare('SELECT awaiting FROM bot_requests WHERE message_id = ?')
        .get(parent.message.id)
    ).toEqual({ awaiting: 1 })
  } finally {
    senderDb.close()
  }
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it("takes a room's question for a bot's closed chat in its Home Chat, not in the closed chat's Run mailbox", async () => {
  // A room member keeps the chat it joined with; that chat once coordinated a Run and has since closed.
  const run = db.createRun({
    objective: 'earlier work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CLOSED
  })
  const delivered = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch(
    {
      id: 'from_a',
      authToken: 'a-device-token',
      method: 'orchestration.peerMailDeliver',
      params: {
        conversationId: 'peerconv_aaaaaaaaaaaa',
        messageId: 'msg_bbbbbbbbbbbb',
        to: 'bot:Docs',
        chat: CLOSED,
        homeOnceClosed: true,
        senderLabel: 'Room on A',
        subject: 'In Room: hello',
        type: 'question',
        sender: { name: 'Room', computer: 'A' }
      },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
    },
    {
      authenticatedCallerFingerprint: 'fingerprint_a',
      pairedDeviceId: 'device_a',
      clientKind: 'runtime'
    }
  )
  expect(delivered).toMatchObject({ ok: true })
  expect(db.getUnreadMessages(`run:${run.id}`)).toEqual([])
  expect(db.getUnreadMessages(`orca_session_id:${HOME}`)).toMatchObject([
    { id: 'msg_bbbbbbbbbbbb' }
  ])
})
