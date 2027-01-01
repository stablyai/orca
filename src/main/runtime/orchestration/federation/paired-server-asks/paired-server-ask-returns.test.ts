import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES,
  serializeRemoteRuntimeRpcRequest
} from '#shared/remote-runtime/remote-runtime-memory-limits'
import { PeerMailReturnParams } from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import { queuePeerMailReply } from '../peer-mail/peer-mail-delivery'
import type { PairedServerAsks } from './paired-server-asks-pull'
import { flushPairedServerReturns } from './paired-server-ask-returns'

const REPLY_PAYLOAD = {
  senderLabel: 'Docs',
  fromAddress: 'bot:docs',
  subject: 'Re: Hi',
  body: 'Answer',
  threadId: 'msg_ask',
  replyTo: 'msg_ask'
}

describe('flushPairedServerReturns', () => {
  let dir: string
  let db: OrchestrationDb

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-ask-returns-'))
    db = new OrchestrationDb(join(dir, 'orchestration.db'))
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function seedConversation(
    conversationId: string,
    environmentId: string,
    peerFingerprint: string,
    messageId: string
  ): void {
    db.peerMail.linkPeerMailMessage({
      conversationId,
      peerFingerprint,
      environmentId,
      messageId,
      senderLabel: 'Ranger'
    })
  }

  function flush(send: (server: string, method: string, params: unknown) => Promise<unknown>) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double carrying only the runtime methods flushPairedServerReturns calls.
    const runtime = {
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          callOrchestrationWorkerServer: send
        }
      }
    } as unknown as OrcaRuntimeService

    const asks: PairedServerAsks = {
      environmentId: 'env_a',
      serverName: 'Build Box',
      serverKey: 'fp_a',
      pairing: 'pairing_a',
      wire: { session: 's1', installationId: 'install_a', name: "Alice's Mac" }
    }

    return flushPairedServerReturns(runtime, asks)
  }

  it('drains a backlog across the request limit without acknowledging unsent replies', async () => {
    seedConversation('conv_a', 'env_a', 'fp_a', 'msg_ask')
    seedConversation('conv_b', 'env_a', 'fp_a', 'msg_other')
    const ids = Array.from({ length: 16 }, (_, i) => `msg_${i}`)
    // Only the UTF-8 wire size, including the second round of escaping, exceeds the limit.
    const reply = { ...REPLY_PAYLOAD, body: '"日'.repeat(8 * 1024) }
    for (const id of ids) {
      queuePeerMailReply(db, 'conv_a', id, reply)
    }
    queuePeerMailReply(db, 'conv_b', 'msg_short', REPLY_PAYLOAD)

    const received: string[] = []
    await flush(async (_server, method, params) => {
      const wire = serializeRemoteRuntimeRpcRequest({
        requestId: 'return',
        deviceToken: 'test',
        method,
        params,
        maxBytes: REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES
      })
      const { items } = PeerMailReturnParams.parse(JSON.parse(wire).params)
      received.push(...items.map((item) => item.messageId))
      return {
        acknowledgments: [{ conversationId: 'conv_a', throughSequence: 999 }],
        gone: ['conv_b']
      }
    })

    expect(received).toEqual([...ids, 'msg_short'])
    expect(db.relayAcks.listPendingFederationRelay('conv_a', 'to_home')).toEqual([])
    expect(db.relayAcks.listPendingFederationRelay('conv_b', 'to_home')).toEqual([])
  })

  it('clamps return acknowledgments and gone entries to the conversations and sequences sent in the page', async () => {
    seedConversation('conv_sent', 'env_a', 'fp_a', 'msg_ask_sent')
    seedConversation('conv_gone', 'env_a', 'fp_a', 'msg_ask_gone')
    seedConversation('conv_other_peer', 'env_b', 'fp_b', 'msg_ask_other')

    queuePeerMailReply(db, 'conv_sent', 'msg_reply_sent_1', REPLY_PAYLOAD)
    queuePeerMailReply(db, 'conv_gone', 'msg_reply_gone_1', REPLY_PAYLOAD)
    queuePeerMailReply(db, 'conv_other_peer', 'msg_reply_other_1', REPLY_PAYLOAD)

    const callOrchestrationWorkerServer = vi.fn().mockImplementation(async () => {
      // Queued while the RPC is in flight: none of these were in the transmitted page.
      queuePeerMailReply(db, 'conv_sent', 'msg_reply_sent_2', REPLY_PAYLOAD)
      queuePeerMailReply(db, 'conv_gone', 'msg_reply_gone_2', REPLY_PAYLOAD)
      seedConversation('conv_unsent_same_peer', 'env_a', 'fp_a', 'msg_ask_unsent')
      queuePeerMailReply(db, 'conv_unsent_same_peer', 'msg_reply_unsent_1', REPLY_PAYLOAD)
      return {
        acknowledgments: [
          { conversationId: 'conv_sent', throughSequence: 999 },
          { conversationId: 'conv_other_peer', throughSequence: 999 },
          { conversationId: 'conv_unsent_same_peer', throughSequence: 999 }
        ],
        gone: ['conv_gone', 'conv_other_peer']
      }
    })

    await flush(callOrchestrationWorkerServer)

    expect(callOrchestrationWorkerServer).toHaveBeenCalledTimes(1)
    expect(
      db.relayAcks.listPendingFederationRelay('conv_sent', 'to_home').map((r) => r.message_id)
    ).toEqual(['msg_reply_sent_2'])
    expect(
      db.relayAcks.listPendingFederationRelay('conv_gone', 'to_home').map((r) => r.message_id)
    ).toEqual(['msg_reply_gone_2'])
    expect(
      db.relayAcks
        .listPendingFederationRelay('conv_unsent_same_peer', 'to_home')
        .map((r) => r.message_id)
    ).toEqual(['msg_reply_unsent_1'])
    expect(
      db.relayAcks.listPendingFederationRelay('conv_other_peer', 'to_home').map((r) => r.message_id)
    ).toEqual(['msg_reply_other_1'])
  })
})
