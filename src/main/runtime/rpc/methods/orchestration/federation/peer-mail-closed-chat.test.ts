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
import { retireCoordinatorChatRuns } from '../../../../orchestration/db/runs/retired-coordinator-runs'
import { botChat, receiveBotHomeMail } from './sending-bot-turn.test-fixture'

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

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it('accepts and acknowledges a paired reply to a closed chat with an unbound Run', async () => {
  const run = db.createRun({
    objective: 'earlier work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CLOSED
  })
  retireCoordinatorChatRuns(db, CLOSED)
  expect(db.getRunRaw(run.id)).toMatchObject({ coordinator_orca_session_id: null })
  const conversation = db.openHomePeerMailConversation({
    environmentId: 'client:device_a/install_a',
    peerFingerprint: 'fingerprint_a',
    localParty: `orca_session_id:${CLOSED}`,
    localPaneKey: null
  })
  const reply = (sequence: number, messageId: string, body: string) => ({
    conversationId: conversation.conversation_id,
    sequence,
    messageId,
    kind: 'peer_mail',
    payload: JSON.stringify({
      senderLabel: 'Helper on A',
      fromAddress: 'term_helper',
      subject: 'Re: question',
      body,
      threadId: null
    })
  })
  const result = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch(
    {
      id: 'return_paired_replies',
      authToken: 'a-device-token',
      method: 'orchestration.peerMailReturn',
      params: {
        items: [reply(1, 'msg_111111111111', 'First.'), reply(2, 'msg_222222222222', 'Second.')]
      },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
    },
    {
      authenticatedCallerFingerprint: 'fingerprint_a',
      pairedDeviceId: 'device_a',
      clientKind: 'runtime'
    }
  )
  expect(result).toMatchObject({
    ok: true,
    result: {
      acknowledgments: [{ conversationId: conversation.conversation_id, throughSequence: 2 }],
      gone: []
    }
  })
  expect(db.getMessageById('msg_111111111111')).toMatchObject({
    to_handle: `orca_session_id:${CLOSED}`
  })
  expect(db.getMessageById('msg_222222222222')).toMatchObject({
    to_handle: `orca_session_id:${CLOSED}`
  })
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

it('does not divert homeOnceClosed mail to Home Chat when the chat record is missing', async () => {
  const missing = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')
  const delivered = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch(
    {
      id: 'from_a_missing',
      authToken: 'a-device-token',
      method: 'orchestration.peerMailDeliver',
      params: {
        conversationId: 'peerconv_aaaaaaaaaaaa',
        messageId: 'msg_cccccccccccc',
        to: 'bot:Docs',
        chat: missing,
        homeOnceClosed: true,
        senderLabel: 'Room on A',
        subject: 'In Room: missing',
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
  expect(delivered).toMatchObject({ ok: false })
  expect(db.getUnreadMessages(`orca_session_id:${HOME}`)).toEqual([])
})

it('does not divert homeOnceClosed mail to Home Chat when lineage is unverifiable', async () => {
  const broken = createOrcaSessionId(() => '55555555-5555-4555-8555-555555555555')
  const missingSuccessor = createOrcaSessionId(() => '66666666-6666-4666-8666-666666666666')
  const brokenChat = botChat('Docs', broken)
  receiveBotHomeMail(runtime, botChat('Docs', HOME), {
    others: [
      {
        ...brokenChat.record,
        conversationCommand: {
          command: 'clear',
          operationId: 'op-1',
          callerKey: 'caller-1',
          phase: 'committed',
          state: 'completed',
          replacementSessionId: missingSuccessor
        }
      }
    ]
  })
  const delivered = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch(
    {
      id: 'from_a_unverifiable',
      authToken: 'a-device-token',
      method: 'orchestration.peerMailDeliver',
      params: {
        conversationId: 'peerconv_aaaaaaaaaaaa',
        messageId: 'msg_dddddddddddd',
        to: 'bot:Docs',
        chat: broken,
        homeOnceClosed: true,
        senderLabel: 'Room on A',
        subject: 'In Room: unverifiable',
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
  expect(delivered).toMatchObject({ ok: false })
  expect(db.getUnreadMessages(`orca_session_id:${HOME}`)).toEqual([])
})
