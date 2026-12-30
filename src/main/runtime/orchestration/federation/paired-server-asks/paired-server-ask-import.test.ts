import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  botChat,
  receiveBotHomeMail
} from '../../../rpc/methods/orchestration/federation/sending-bot-turn.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { importPairedServerItem } from './paired-server-ask-import'
import { flushPairedServerReturns } from './paired-server-ask-returns'
import type { PairedServerAsks } from './paired-server-asks-pull'

describe('importPairedServerItem', () => {
  let dir: string | null = null
  let db: OrchestrationDb | null = null

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    db?.close()
    db = null
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
      dir = null
    }
  })

  it('drops pulled items with non-peerconv conversation IDs so worker dispatches are never exposed', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-ask-import-'))
    db = new OrchestrationDb(join(dir, 'computer.db'))
    const runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue("Alice's Mac")
    vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
    const callServer = vi
      .spyOn(runtime.parts.orchestration, 'callOrchestrationWorkerServer')
      .mockResolvedValue({
        acknowledgments: [],
        gone: []
      })
    runtime.parts.crew.setOrchestrationDb(db)

    const workerDispatchId = 'ctx_112233445566'
    db.relayQueue.enqueueFederationRelay({
      dispatchId: workerDispatchId,
      direction: 'to_home',
      kind: 'worker_done',
      messageId: 'msg_worker_report',
      payload: JSON.stringify({ body: 'sensitive worker report' })
    })

    const asks: PairedServerAsks = {
      environmentId: 'env_s',
      serverName: 'Build Box',
      serverKey: 'fingerprint_s',
      pairing: 'fingerprint_a',
      wire: {
        session: 'session_1',
        installationId: 'install_a',
        name: "Alice's Mac"
      }
    }

    const imported = await importPairedServerItem(runtime, db, asks, {
      conversationId: workerDispatchId,
      messageId: 'msg_probe_0001',
      kind: 'client_ask',
      payload: JSON.stringify({
        to: 'bot:docs',
        senderLabel: 'Ranger',
        subject: 'Probe',
        type: 'question',
        rootSession: 'orca_session_id:ranger'
      })
    })
    await flushPairedServerReturns(runtime, asks)

    expect(imported).toEqual({ card: false })
    expect(db.peerMail.getPeerMailConversation(workerDispatchId)).toBeUndefined()
    expect(callServer).not.toHaveBeenCalled()
    expect(db.relayAcks.listPendingFederationRelay(workerDispatchId, 'to_home', 10)).toMatchObject([
      { dispatch_id: workerDispatchId, message_id: 'msg_worker_report' }
    ])
  })

  it.each([
    { botName: 'orca:background-tasks', mark: 1 },
    { botName: 'orca-helper', mark: 0 }
  ])('marks a reply pulled from a server by its bot name $botName', async ({ botName, mark }) => {
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-ask-import-'))
    db = new OrchestrationDb(join(dir, 'computer.db'))
    const runtime = new OrcaRuntimeService(null)
    runtime.parts.crew.setOrchestrationDb(db)
    const home = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
    receiveBotHomeMail(runtime, botChat('Docs', home))
    const conversationId = 'peerconv_000000000001'
    db.peerMail.insertPeerMailMessage({
      conversationId,
      peerFingerprint: 'fingerprint_a',
      environmentId: 'env_s',
      remoteParty: null,
      message: {
        id: 'msg_ask',
        from: 'Ranger',
        to: `orca_session_id:${home}`,
        subject: 'Status check'
      }
    })
    const asks: PairedServerAsks = {
      environmentId: 'env_s',
      serverName: 'Build Box',
      serverKey: 'fingerprint_s',
      pairing: 'fingerprint_a',
      wire: { session: 'session_1', installationId: 'install_a', name: "Alice's Mac" }
    }

    await importPairedServerItem(runtime, db, asks, {
      conversationId,
      messageId: 'msg_reply',
      kind: 'client_reply',
      payload: JSON.stringify({
        senderLabel: 'Ranger',
        senderKnown: true,
        sender: {
          name: null,
          computer: 'Build Box',
          bot: { id: 'bot_1', name: botName, avatar: null }
        },
        to: `orca_session_id:${home}`,
        subject: 'Re: Status check',
        body: 'Still on it.',
        threadId: null
      })
    })

    expect(db.inbox.getMessageById('msg_reply')?.sender_unverified).toBe(mark)
  })

  it("drops only a reply for a missing Run: the next reply arrives, and a closed chat's reply is kept", async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-ask-import-'))
    const computer = new OrchestrationDb(join(dir, 'computer.db'))
    db = computer
    const runtime = new OrcaRuntimeService(null)
    runtime.parts.crew.setOrchestrationDb(computer)
    const home = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
    const closed = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
    const others = [botChat('Docs', closed).record]
    receiveBotHomeMail(runtime, botChat('Docs', home), { others, retired: closed })
    const conversationId = 'peerconv_000000000001'
    for (const chat of [home, closed]) {
      computer.peerMail.insertPeerMailMessage({
        conversationId,
        peerFingerprint: 'fingerprint_a',
        environmentId: 'env_s',
        remoteParty: null,
        message: {
          id: `msg_ask_${chat}`,
          from: 'Ranger',
          to: `orca_session_id:${chat}`,
          subject: 'Status check'
        }
      })
    }
    const asks: PairedServerAsks = {
      environmentId: 'env_s',
      serverName: 'Build Box',
      serverKey: 'fingerprint_s',
      pairing: 'fingerprint_a',
      wire: { session: 'session_1', installationId: 'install_a', name: "Alice's Mac" }
    }
    const reply = (messageId: string, to: string) =>
      importPairedServerItem(runtime, computer, asks, {
        conversationId,
        messageId,
        kind: 'client_reply',
        payload: JSON.stringify({
          senderLabel: 'Ranger',
          to,
          subject: 'Re: Status check',
          body: 'Still on it.',
          threadId: null
        })
      })

    await expect(reply('msg_missing_run', 'run:run_000000000000')).resolves.toEqual({ card: false })
    expect(computer.inbox.getMessageById('msg_missing_run')).toBeUndefined()
    await reply('msg_behind_it', `orca_session_id:${home}`)
    expect(computer.inbox.getMessageById('msg_behind_it')).toMatchObject({
      to_handle: `orca_session_id:${home}`
    })

    await reply('msg_closed_no_run', `orca_session_id:${closed}`)
    expect(computer.inbox.getMessageById('msg_closed_no_run')).toMatchObject({
      to_handle: `orca_session_id:${closed}`
    })

    // Its ask waited in the mailbox of a Run the chat led, so that is where it took part.
    const run = computer.runs.createRun({
      objective: 'earlier work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: closed
    })
    computer.db
      .prepare('UPDATE messages SET to_handle = ? WHERE id = ?')
      .run(`run:${run.id}`, `msg_ask_${closed}`)
    await reply('msg_closed_chat', `orca_session_id:${closed}`)
    expect(computer.inbox.getMessageById('msg_closed_chat')).toMatchObject({
      to_handle: `run:${run.id}`
    })

    await reply('msg_to_run', `run:${run.id}`)
    expect(computer.inbox.getMessageById('msg_to_run')).toMatchObject({
      to_handle: `run:${run.id}`
    })

    const stranger = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')
    await reply('msg_stranger', `orca_session_id:${stranger}`)
    expect(computer.inbox.getMessageById('msg_stranger')).toBeUndefined()
  })

  it.each([
    { asker: 'an unknown sender', to: 'bot:docs', senderKnown: undefined, known: undefined },
    { asker: 'a known sender', to: 'bot:docs', senderKnown: true, known: true },
    { asker: 'a known sender of orca:fake', to: 'orca:fake', senderKnown: true, known: undefined }
  ])('declines an ask from $asker no more sure of it than the ask was', async (row) => {
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-ask-import-'))
    db = new OrchestrationDb(join(dir, 'computer.db'))
    const runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue("Alice's Mac")
    vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
    runtime.parts.crew.setOrchestrationDb(db)
    const conversationId = 'peerconv_000000000001'

    await importPairedServerItem(
      runtime,
      db,
      {
        environmentId: 'env_s',
        serverName: 'Build Box',
        serverKey: 'fingerprint_s',
        pairing: 'fingerprint_a',
        wire: { session: 'session_1', installationId: 'install_a', name: "Alice's Mac" }
      },
      {
        conversationId,
        messageId: 'msg_ask',
        kind: 'client_ask',
        payload: JSON.stringify({
          to: row.to,
          senderLabel: 'Ranger',
          ...(row.senderKnown ? { senderKnown: true } : {}),
          subject: 'Probe',
          type: 'question',
          rootSession: 'orca_session_id:ranger'
        })
      }
    )

    const [notice] = db.relayAcks.listPendingFederationRelay(conversationId, 'to_home', 10)
    expect(JSON.parse(notice!.payload).senderKnown).toBe(row.known)
  })
})
