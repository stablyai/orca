import { pairedGroupImages } from './peer-mail-group-images.test-fixture'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  botChat,
  DANA_ASKER,
  DANA_OPENER,
  receiveBotHomeMail
} from './sending-bot-turn.test-fixture'
import { turnActsForOwner } from '../../../../../bots/access/bot-request-asker'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { turnInputFor } from '../../../../../codex/structured/turns/codex-structured-message-options'
import { PeerMailDeliverParams } from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { generateId } from '../../../../orchestration/db/generated-id'
import { setAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS } from '../../structured-sessions/attachments/structured-agent-session-attachments'
import { acpPromptBlocks } from '../../../../../acp/turns/acp-prompt-content'
import {
  structuredMailMessage,
  structuredMailSource
} from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import { isConversationReport } from '../../../../../external-conversations/external-conversation-turn-opener'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/federation/environment-transport'
import { settleRemovedPairedServer } from '../../../../orchestration/federation/peer-mail/paired-server-changes'
import { storePeerReply } from '../../../../orchestration/federation/peer-mail/peer-reply-store'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcContext } from '../../../core'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { readInboxReply } from '../../../../orchestration/db/messages/inbox-reply-read'
import { OrcaRuntimeRpcServer } from '../../../server/runtime-rpc'
import { STATUS_METHODS } from '../../host-management/status'
import { TERMINAL_QUERY_METHODS } from '../../terminal/terminal-query-methods'

// Retries run at once so a recovering pull loop is observable without waiting out its backoff.
vi.mock(
  '../../../../orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)

const A_PANE = 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B_PANE = 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CHAT_ON_A = 'orca_session_id:11111111-1111-4111-8111-111111111111'
const CHAT_ON_B = 'orca_session_id:22222222-2222-4222-8222-222222222222'

type Side = { db: OrchestrationDb; runtime: OrcaRuntimeService; dispatcher: RpcDispatcher }

describe('agent mail between paired Orca servers', () => {
  let dir: string
  let a: Side
  let b: Side
  let bCapabilities: (capabilities: string[]) => string[]
  let bClientKind: 'runtime' | 'mobile'
  let aCredential: string
  let hasEnvironment: () => boolean
  const cliServers = new Map<Side, OrcaRuntimeRpcServer>()

  async function cli(side: Side, ...args: string[]) {
    for (const name of [
      'AGENT_SESSION_ID',
      'TERMINAL_HANDLE',
      'PANE_KEY',
      'PAIRING_CODE',
      'REMOTE_PAIRING',
      'ENVIRONMENT',
      'AGENT_LAUNCH_TOKEN'
    ]) {
      vi.stubEnv(`ORCA_${name}`, '')
    }
    for (const name of ['ID', 'INCARNATION', 'PROFILE_PATH']) {
      vi.stubEnv(`ORCA_RUNTIME_SOURCE_${name}`, '')
    }
    const userDataPath = join(dir, side === a ? 'cli-a' : 'cli-b')
    vi.stubEnv('ORCA_USER_DATA_PATH', userDataPath)
    if (!cliServers.has(side)) {
      mkdirSync(userDataPath, { recursive: true })
      const server = new OrcaRuntimeRpcServer({
        runtime: side.runtime,
        userDataPath,
        methods: [...STATUS_METHODS, ...TERMINAL_QUERY_METHODS, ...ORCHESTRATION_METHODS]
      })
      await server.start()
      cliServers.set(side, server)
    }
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
    process.exitCode = 0
    try {
      const cliPath = '../../../../../../cli/index'
      const { main } = await import(cliPath)
      await main(['orchestration', ...args, '--json', '--full'])
      const last: unknown = logs.mock.lastCall?.[0]
      return typeof last === 'string' ? JSON.parse(last) : undefined
    } finally {
      logs.mockRestore()
      process.exitCode = 0
    }
  }

  function openSide(name: string, machine: string, transport?: OrchestrationEnvironmentTransport) {
    const db = new OrchestrationDb(join(dir, `${name}.db`))
    const runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue(machine)
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    const panes: Record<string, string> = { term_a: A_PANE, term_b: B_PANE }
    vi.spyOn(runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation(
      (handle) => panes[handle] ?? null
    )
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
      (handle) => panes[handle] ?? null
    )
    runtime.parts.crew.setOrchestrationDb(db)
    return {
      db,
      runtime,
      dispatcher: new RpcDispatcher({
        runtime,
        methods: [...ORCHESTRATION_METHODS, ...STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS]
      })
    }
  }

  const transport: OrchestrationEnvironmentTransport = {
    resolve: () => ({
      environmentId: 'env_b',
      name: 'devB',
      peerFingerprint: 'fingerprint_b',
      homePeerFingerprint: aCredential
    }),
    hasEnvironment: () => hasEnvironment(),
    call: async (_selector, method, params) => {
      if (method === 'status.get') {
        const status = b.runtime.parts.host.getStatus()
        return {
          id: 'status',
          ok: true,
          result: { ...status, capabilities: bCapabilities(status.capabilities ?? []) },
          _meta: { runtimeId: b.runtime.parts.host.getRuntimeId() }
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
          authenticatedCallerFingerprint: aCredential,
          pairedDeviceId: 'device_a',
          clientCapabilities: ['agent-session.structured.v1'],
          clientKind: bClientKind
        }
      )) as RuntimeRpcResponse<unknown>
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-peer-mail-'))
    bCapabilities = (capabilities) => capabilities
    bClientKind = 'runtime'
    aCredential = 'fingerprint_a'
    hasEnvironment = () => true
    b = openSide('b', 'Build Box')
    a = openSide('a', "Jinwoo's Mac", transport)
  })

  afterEach(async () => {
    setAgentSessionAttachmentStore(null)
    vi.restoreAllMocks()
    setStructuredAgentSessionHost(null)
    for (const server of cliServers.values()) {
      await server.stop()
    }
    cliServers.clear()
    a.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    b.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    a.db.close()
    b.db.close()
    rmSync(dir, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  let requestCount = 0
  function mutation(side: Side, method: string, params: Record<string, unknown>) {
    requestCount += 1
    return side.dispatcher.dispatch({
      id: `${method}_${requestCount}`,
      authToken: 'local',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: `request_${requestCount}`,
      method,
      params
    })
  }

  function mailFor(side: Side, handle: string) {
    return side.db.inbox.getUnreadMessages(handle)
  }

  /** `sending`: a bot on A whose chat's running turn opened with this message. */
  function receivingBotHome(held = false, sending?: { opener: unknown }): string[] {
    const sender = botChat('Scout', CHAT_ON_A.slice('orca_session_id:'.length))
    const notes = receiveBotHomeMail(
      b.runtime,
      botChat('Docs', CHAT_ON_B.slice('orca_session_id:'.length)),
      { held, opener: sending?.opener, others: sending ? [sender.record] : [] }
    )
    if (sending) {
      vi.spyOn(a.runtime.parts.bots.records, 'list').mockReturnValue([sender.bot])
      vi.spyOn(a.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
        undefined
      )
    }
    return notes
  }

  const groupImages = (second = false) =>
    pairedGroupImages(dir, a, b, transport, CHAT_ON_B.slice('orca_session_id:'.length), second)

  it('delivers current group images as ordered provider blocks in the named chat only', async () => {
    const { chat, claims, post, bytes, wire, peer, call } = await groupImages()
    expect(await post([0], false, '')).toMatchObject([{ state: 'sent', imageDelivery: 'admitted' }])
    expect(await post([1, 0, 1], true)).toMatchObject([
      { state: 'failed', failure: { code: 'groupRemoteImageChatUnavailable' } },
      { state: 'sent', imageDelivery: 'admitted' }
    ])
    expect(claims).toEqual([chat, chat])
    expect(JSON.stringify(wire)).not.toMatch(/private-|weren't sent|iVBOR/)
    const mail = mailFor(b, CHAT_ON_B)
    expect(mail).toHaveLength(2)
    for (const [i, message] of mail.entries()) {
      const { body, whole } = structuredMailMessage({
        db: b.db,
        mailboxHandle: CHAT_ON_B,
        dispatchId: null,
        message,
        sessionId: chat,
        cliCommand: 'orca',
        senderSnapshot: (sender) => ({ name: sender.address, agent: null }),
        followUp: undefined
      })
      expect(whole).toBe(true)
      const refs = body.blocks.flatMap((block) =>
        block.type === 'image-ref' && block.path ? [block.path] : []
      )
      expect(refs.every((path) => peer.uploadedBy(path, chat, 'device_a'))).toBe(true)
      expect(new Set(refs).size).toBe(i ? 2 : 1)
      const blocks = await acpPromptBlocks(body, true)
      expect(
        blocks.flatMap((block) =>
          block.type === 'image' ? [Buffer.from(block.data, 'base64')] : []
        )
      ).toEqual(i ? [bytes[1], bytes[0], bytes[1]] : [bytes[0]])
    }
    expect(await call('devB', 'orchestration.peerMailDeliver', wire[0])).toMatchObject({
      ok: true,
      result: { admittedImages: { chat, count: 1 } }
    })
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(2)
    expect(claims).toHaveLength(2)
  })

  it('isolates seven group images across two bot chats on one paired computer', async () => {
    const { chat, otherChat, bytes, post, peer } = await groupImages(true)
    expect(await post([0, 1, 2, 3, 4, 5, 6])).toMatchObject([
      { state: 'sent', imageDelivery: 'admitted' },
      { state: 'sent', imageDelivery: 'admitted' }
    ])
    const seen = new Set<string>()
    for (const sessionId of [chat, otherChat]) {
      const mailboxHandle = `orca_session_id:${sessionId}`
      const [message] = mailFor(b, mailboxHandle)
      const { body } = structuredMailMessage({
        db: b.db,
        mailboxHandle,
        dispatchId: null,
        message: message!,
        sessionId,
        cliCommand: 'orca',
        senderSnapshot: (sender) => ({ name: sender.address, agent: null }),
        followUp: undefined
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no skills to resolve.
      const input = turnInputFor({} as Parameters<typeof turnInputFor>[0], body).filter(
        (x) => x.type === 'localImage'
      )
      expect(input).toHaveLength(7)
      for (const { path } of input) {
        expect(typeof path === 'string' && peer.uploadedBy(path, sessionId, 'device_a')).toBe(true)
        seen.add(String(path))
      }
      const blocks = await acpPromptBlocks(body, true)
      expect(
        blocks.flatMap((x) => (x.type === 'image' ? [Buffer.from(x.data, 'base64')] : []))
      ).toEqual([bytes[0], bytes[1], bytes[0], bytes[1], bytes[0], bytes[1], bytes[0]])
      expect(
        b.db.db
          .prepare('SELECT upload_id FROM agent_session_attachment_claims WHERE session_id=?')
          .all(sessionId)
      ).toHaveLength(7)
    }
    expect(seen.size).toBe(14)
  })

  it('keeps omissions and lost image receipts distinct from accepted images', async () => {
    const { post, wire, fail, claims } = await groupImages()
    bCapabilities = (caps) => caps.filter((cap) => cap !== 'orchestration.peer-chat-images.v1')
    expect(await post([0])).toMatchObject([{ state: 'sent', imageDelivery: 'omitted' }])
    expect(mailFor(b, CHAT_ON_B)[0]?.body).toContain("1 image(s) in this post weren't sent")
    expect(claims).toEqual([])
    bCapabilities = (caps) => caps
    fail('upload')
    expect(await post([0, 1], true)).toMatchObject([
      { state: 'failed', failure: { code: 'groupRemoteImageUploadFailed' } },
      { state: 'sent', imageDelivery: 'admitted' }
    ])
    fail('lost')
    expect(await post([0])).toMatchObject([{ state: 'unknown', imageDelivery: 'unconfirmed' }])
    fail('plain')
    expect(await post([0])).toMatchObject([
      {
        state: 'unknown',
        imageDelivery: 'unconfirmed',
        failure: { code: 'groupRemoteImageReceiptMissing' }
      }
    ])
    expect(wire).toHaveLength(4)
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(4)
  })

  it('releases only failed group image claims and keeps a retried delivery after a lost reply', async () => {
    const { post, wire, call, fail } = await groupImages()
    const held = () =>
      b.db.db
        .prepare('SELECT upload_id FROM agent_session_attachment_claims ORDER BY upload_id')
        .all()
    fail('lost')
    await post([0])
    const delivered = held()
    expect(delivered).toHaveLength(1)
    b.db.db.exec(`CREATE TEMP TRIGGER refuse_question BEFORE INSERT ON messages
      BEGIN SELECT RAISE(ABORT, 'question refused'); END`)
    await post([1, 0])
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(1)
    expect(held()).toEqual(delivered)
    const retry = PeerMailDeliverParams.parse(wire[1])
    const previous = PeerMailDeliverParams.parse(wire[0])
    expect(
      await call('devB', 'orchestration.peerMailDeliver', {
        ...retry,
        attachments: [...previous.attachments!, ...retry.attachments!]
      })
    ).toMatchObject({ ok: false })
    expect(held()).toEqual(delivered)
    b.db.db.exec('DROP TRIGGER refuse_question')
    expect(await call('devB', 'orchestration.peerMailDeliver', retry)).toMatchObject({
      ok: true,
      result: { admittedImages: { count: 2 } }
    })
    expect(held()).toHaveLength(3)
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(2)

    // The bot pauses between the attachment check and the admission check.
    const enabled = vi
      .spyOn(b.runtime.parts.bots.records, 'enabled')
      .mockImplementation(() => held().length === 3)
    await post([1])
    expect(held()).toHaveLength(3)
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(2)
    enabled.mockReturnValue(true)

    // The transaction is already durable when the chat is woken.
    vi.spyOn(b.runtime.parts.mail, 'notifyMessageArrived').mockImplementationOnce(() => {
      throw new Error('Wake failed')
    })
    await post([0])
    expect(held()).toHaveLength(4)
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(3)
    expect(await call('devB', 'orchestration.peerMailDeliver', wire[3])).toMatchObject({ ok: true })
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(3)
  })

  it('refuses cross-device and cross-chat uploads, foreign paths, stale replay and disguised images', async () => {
    const { post, images, bytes, peer, chat, claims, call, wire } = await groupImages()
    await post([0])
    const sent = PeerMailDeliverParams.parse(wire[0])
    const send = (path: string) =>
      call('devB', 'orchestration.peerMailDeliver', {
        ...sent,
        messageId: generateId('msg'),
        attachments: [path]
      })
    const upload = async (callerKey: string, sessionId: string, data: Buffer) => {
      const { uploadId } = await peer.startUpload({
        callerKey,
        sessionId,
        name: 'check.png',
        byteLength: data.length
      })
      await peer.appendChunk({
        callerKey,
        uploadId,
        offset: 0,
        contentBase64: data.toString('base64')
      })
      return (await peer.commitUpload({ callerKey, uploadId })).path
    }
    expect(await send(images[0]!.path)).toMatchObject({ ok: false })
    expect(await send(await upload('device_x', chat, bytes[0]!))).toMatchObject({ ok: false })
    expect(await send(await upload('device_a', 'other-chat', bytes[0]!))).toMatchObject({
      ok: false
    })
    expect(await send(await upload('device_a', chat, Buffer.from('not an image')))).toMatchObject({
      ok: false
    })
    expect(
      await call('devB', 'orchestration.peerMailDeliver', { ...sent, chat: 'other-chat' })
    ).toMatchObject({ ok: false })
    expect(await post(Array(21).fill(0))).toMatchObject([{ state: 'failed' }])
    vi.spyOn(b.runtime.parts.bots.records, 'enabled').mockReturnValue(false)
    expect(await send(await upload('device_a', chat, bytes[0]!))).toMatchObject({ ok: false })
    expect(claims).toEqual([chat])
    expect(mailFor(b, CHAT_ON_B)).toHaveLength(1)
  })

  /** What a call a chat makes on its own computer carries. */
  function chatContext(side: Side, address: string): RpcContext {
    const sessionId = address.slice('orca_session_id:'.length)
    const context = {
      runtime: side.runtime,
      orchestrationCaller: {
        address,
        terminalHandle: null,
        orcaSessionId: sessionId,
        sessionId,
        paneKey: null
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    return context as unknown as RpcContext
  }

  async function botAsksAcross(
    opener: unknown,
    to = 'bot:Docs',
    type: 'question' | 'handoff' | 'status' = 'question',
    threadId?: string
  ) {
    receivingBotHome(false, { opener })
    const send = ORCHESTRATION_METHODS.find((method) => method.name === 'orchestration.send')!
    await send.handler(
      { from: CHAT_ON_A, on: 'devB', to, subject: 'Review it', type, threadId },
      chatContext(a, CHAT_ON_A)
    )
    const message = mailFor(b, CHAT_ON_B).at(-1)
    return JSON.parse(b.db.botRequests.getBotRequest(message!.id)!.record)
  }

  it.each(['bot:Docs', CHAT_ON_B, CHAT_ON_B.slice('orca_session_id:'.length)])(
    "holds a teammate's turn on A to the teammate on B, never to the owner alone (to %s)",
    async (to) => {
      const record = await botAsksAcross(DANA_OPENER, to)
      expect(record.askers).toEqual([{ kind: 'owner' }, DANA_ASKER])
      expect(record.askedBy).toEqual([{ kind: 'owner' }, DANA_ASKER])
      expect(turnActsForOwner({ askers: record.askers })).toBe(false)
    }
  )

  /** Whether the asking chat on A is in a turn its chat app thread started. */
  function askingTurn(startsInThread: boolean): { inThread: boolean } {
    const turn = { inThread: startsInThread }
    const seam = {
      replyTarget: () => null,
      conversationTurn: (_: unknown, id: string) =>
        turn.inThread && id === CHAT_ON_A.slice('orca_session_id:'.length)
    }
    vi.spyOn(a.runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a paired send reads only these two from the seam.
      seam as unknown as ReturnType<typeof a.runtime.parts.bots.getExternalConversationSeam>
    )
    return turn
  }

  async function docsReplies(id: string, body: string) {
    const reply = ORCHESTRATION_METHODS.find((method) => method.name === 'orchestration.reply')!
    await reply.handler({ id, body }, chatContext(b, CHAT_ON_B))
  }

  /** The body of each mail the asking chat got, and whether its answer to it goes to the thread. */
  function goesToThread(readBy = CHAT_ON_A): Record<string, boolean> {
    return Object.fromEntries(
      mailFor(a, CHAT_ON_A).map((message) => [
        message.body,
        isConversationReport({
          kind: 'message',
          role: 'user',
          blocks: [],
          from: structuredMailSource({
            db: a.db,
            mailboxHandle: CHAT_ON_A,
            dispatchId: null,
            batch: [message],
            senderSnapshot: (sender) => ({ name: sender.address, agent: null }),
            sessionId: readBy.slice('orca_session_id:'.length)
          })
        })
      ])
    )
  }

  it.each([
    { place: 'a thread', asked: 'question', inThread: true },
    { place: 'a thread', asked: 'handoff', inThread: true },
    { place: 'the Home chat', asked: 'question', inThread: false }
  ] as const)(
    'sends every answer to a $asked from $place back to that place only',
    async ({ asked, inThread }) => {
      const turn = askingTurn(inThread)
      await botAsksAcross(DANA_OPENER, 'bot:Docs', asked)
      const request = mailFor(b, CHAT_ON_B)[0]!.id
      await docsReplies(request, 'I am on it.')
      await docsReplies(request, '4.7.1')
      // The thread's own turn is over by the time the answer comes.
      turn.inThread = false
      a.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
      await vi.waitFor(() => expect(mailFor(a, CHAT_ON_A)).toHaveLength(2))

      expect(goesToThread()).toEqual({ 'I am on it.': inThread, '4.7.1': inThread })
      expect(goesToThread(CHAT_ON_B)).toEqual({ 'I am on it.': false, '4.7.1': false })
      expect(a.db.botRequestOutcomes.getBotRequestOutcome(request)).toBe(
        inThread ? 'answered' : null
      )
    }
  )

  it('keeps an answer in Orca when it comes from a computer that was not asked', async () => {
    askingTurn(true)
    await botAsksAcross(DANA_OPENER)
    const asked = mailFor(b, CHAT_ON_B)[0]!.id
    // The same ask to a bot of this Orca.
    const local = JSON.parse(a.db.botRequests.getBotRequest(asked)!.record)
    delete local.peerConversation
    a.db.botRequests.reserveBotRequest({
      messageId: 'msg_local',
      rootKey: 'send:msg_local',
      fromBotId: null,
      toBotId: 'docs',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify(local)
    })
    const other = a.db.peerMail.openHomePeerMailConversation({
      environmentId: 'env_c',
      peerFingerprint: 'fingerprint_c',
      localParty: CHAT_ON_A,
      localPaneKey: null
    })
    for (const requestId of [asked, 'msg_local']) {
      storePeerReply(a.runtime, a.db, other, `reply_${requestId}`, {
        senderLabel: 'Docs on devC',
        fromAddress: CHAT_ON_B,
        subject: 'Re: Review it',
        body: `for ${requestId}`,
        threadId: requestId,
        replyTo: requestId,
        botAnswer: { requestId, view: { from: 'Docs' } }
      })
    }

    expect(goesToThread()).toEqual({ [`for ${asked}`]: false, 'for msg_local': false })
    expect(a.db.botRequestOutcomes.getBotRequestOutcome(asked)).toBeNull()
  })

  it.each(['question', 'status'] as const)(
    "keeps the answer to an Orca-only %s in Orca when it shares the thread ask's mail thread",
    async (followUp) => {
      const turn = askingTurn(true)
      await botAsksAcross(DANA_OPENER)
      const asked = mailFor(b, CHAT_ON_B)[0]!.id
      turn.inThread = false
      if (followUp === 'question') {
        await botAsksAcross(DANA_OPENER, 'bot:Docs', followUp, asked)
        await docsReplies(mailFor(b, CHAT_ON_B).at(-1)!.id, 'private')
      } else {
        // A bot can't answer status mail; another agent's reply names only the mail it answers.
        const conversation = a.db.peerMail.openHomePeerMailConversation({
          environmentId: 'env_b',
          peerFingerprint: aCredential,
          localParty: CHAT_ON_A,
          localPaneKey: null
        })
        storePeerReply(a.runtime, a.db, conversation, 'msg_private', {
          senderLabel: 'Docs on devB',
          fromAddress: CHAT_ON_B,
          subject: 'Re: Note',
          body: 'private',
          threadId: asked,
          replyTo: 'msg_status'
        })
      }
      a.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
      await vi.waitFor(() => expect(mailFor(a, CHAT_ON_A)).toHaveLength(1))

      expect(goesToThread()).toEqual({ private: false })
    }
  )

  it('tells the thread that no answer will come after an unpair, also from inside another mail thread', async () => {
    askingTurn(true)
    await botAsksAcross(DANA_OPENER, 'bot:Docs', 'question', 'msg_older')
    const asked = mailFor(b, CHAT_ON_B)[0]!.id

    settleRemovedPairedServer(a.runtime, a.db, 'env_b', 'devB')

    expect(Object.values(goesToThread())).toEqual([true])
    expect(a.db.botRequestOutcomes.getBotRequestOutcome(asked)).toBe('dropped')
  })

  it('forgets a request that was refused, and keeps one that may have arrived', async () => {
    askingTurn(true)
    const recorded = () => a.db.db.prepare('SELECT message_id FROM bot_requests').all().length
    const call = transport.call
    let recordedAtDelivery = 0
    let answerLost = false
    const delivery = vi.spyOn(transport, 'call').mockImplementation(async (...args) => {
      if (args[1] === 'orchestration.peerMailDeliver') {
        recordedAtDelivery = recorded()
        if (answerLost) {
          throw new Error('timed out')
        }
      }
      return call(...args)
    })
    await expect(botAsksAcross(DANA_OPENER, 'bot:Nobody')).rejects.toThrow(
      'There is no bot named Nobody'
    )
    expect(recordedAtDelivery).toBe(1)
    expect(recorded()).toBe(0)

    answerLost = true
    await expect(botAsksAcross(DANA_OPENER)).rejects.toThrow('timed out')
    expect(recorded()).toBe(1)
    delivery.mockRestore()
  })

  it('settles only the question a reply names when two share a thread', async () => {
    const ask = (subject: string, threadId?: string) =>
      cli(
        a,
        'send',
        '--from',
        'term_a',
        '--on',
        'devB',
        '--to',
        'term_b',
        '--subject',
        subject,
        '--type',
        'question',
        ...(threadId ? ['--thread-id', threadId] : [])
      )
    const first: string = (await ask('Which branch?')).result.message.id
    const second: string = (await ask('Which port?', first)).result.message.id
    expect(mailFor(b, 'term_b').map((m) => m.id)).toEqual([first, second])

    await cli(b, 'reply', '--id', second, '--body', '5173', '--from', 'term_b')
    a.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
    await vi.waitFor(() => expect(mailFor(a, 'term_a')).toHaveLength(1))

    expect(mailFor(a, 'term_a')[0]).toMatchObject({ thread_id: first, reply_to: second })
    const awaiting = a.db.db
      .prepare('SELECT message_id FROM peer_questions_out WHERE awaiting = 1')
      .all()
      .map((row) => row.message_id)
    expect(awaiting).toEqual([first])
  })

  it('delivers a reply queued before both servers restart exactly once', async () => {
    await mutation(a, 'orchestration.send', {
      from: 'term_a',
      on: 'devB',
      to: 'term_b',
      subject: 'Long job'
    })
    const [onB] = mailFor(b, 'term_b')
    await mutation(b, 'orchestration.reply', { id: onB!.id, body: 'Done.', from: 'term_b' })

    a.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    a.db.close()
    b.db.close()
    b = openSide('b', 'Build Box')
    a = openSide('a', "Jinwoo's Mac", transport)

    a.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
    await vi.waitFor(() => expect(mailFor(a, 'term_a')).toHaveLength(1))
    expect(b.db.peerMail.listPeerConversationIdsWithPendingReplies('fingerprint_a')).toEqual([])
  })

  it('takes mail between servers only from a paired computer, not a phone', async () => {
    bClientKind = 'mobile'

    const sent = await mutation(a, 'orchestration.send', {
      from: 'term_a',
      on: 'devB',
      to: 'term_b',
      subject: 'Hello'
    })

    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'mail_requires_server_pairing' }
    })
    expect(readInboxReply(b.db, { limit: 10 }).messages).toEqual([])
  })

  it('replays a peer mail send without delivering it twice', async () => {
    const request = {
      id: 'send_once',
      authToken: 'local',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'peer_send_once',
      method: 'orchestration.send',
      params: {
        from: 'term_a',
        on: 'devB',
        to: 'term_b',
        subject: 'Only this server',
        type: 'question'
      }
    }
    expect(await a.dispatcher.dispatch(request)).toMatchObject({ ok: true })
    expect(await a.dispatcher.dispatch(request)).toMatchObject({ ok: true })
    expect(mailFor(b, 'term_b')).toMatchObject([{ subject: 'Only this server', type: 'question' }])
  })

  it('acknowledges a retried delivery after its recipient is gone, storing it once', async () => {
    const deliver = {
      conversationId: 'peerconv_aaaaaaaaaaaa',
      messageId: 'msg_aaaaaaaaaaaa',
      to: 'term_b',
      senderLabel: "term_a on Jinwoo's Mac",
      subject: 'Once'
    }
    const first = await transport.call('devB', 'orchestration.peerMailDeliver', deliver)
    vi.mocked(b.runtime.parts.records.getLiveTerminalPaneKey).mockReturnValue(null)

    const retried = await transport.call('devB', 'orchestration.peerMailDeliver', deliver)

    expect(first).toMatchObject({ ok: true })
    expect(retried).toMatchObject({ ok: true, result: { message: { id: 'msg_aaaaaaaaaaaa' } } })
    expect(
      readInboxReply(b.db, { limit: 10 }).messages.filter((message) => message.subject === 'Once')
    ).toHaveLength(1)
  })

  it('refuses mail to a worker another Orca coordinates', async () => {
    vi.spyOn(b.db.remoteStops, 'findActiveRemoteAttachmentForPane').mockImplementation((paneKey) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      paneKey === B_PANE ? ({ dispatch_id: 'ctx_remote', state: 'ready' } as never) : undefined
    )

    const sent = await mutation(a, 'orchestration.send', {
      from: 'term_a',
      on: 'devB',
      to: 'term_b',
      subject: 'Side mail'
    })

    expect(sent).toMatchObject({ ok: false, error: { code: 'capability_unsupported' } })
    expect(readInboxReply(b.db, { limit: 10 }).messages).toEqual([])
  })

  it('keeps a queued reply when the server resets its tasks', async () => {
    await mutation(a, 'orchestration.send', {
      from: 'term_a',
      on: 'devB',
      to: 'term_b',
      subject: 'Ask'
    })
    a.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    const [onB] = mailFor(b, 'term_b')
    await mutation(b, 'orchestration.reply', { id: onB!.id, body: 'Kept.', from: 'term_b' })

    b.db.resets.resetTasks()

    a.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
    await vi.waitFor(() =>
      expect(mailFor(a, 'term_a').map((message) => message.body)).toEqual(['Kept.'])
    )
  })
})
