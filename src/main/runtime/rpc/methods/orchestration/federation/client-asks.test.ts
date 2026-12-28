import { mkdtempSync, rmSync } from 'node:fs'
import { BOT_REQUEST_UNREAD_NOTE_PAIRED } from '../../../../../bots/requests/bot-request-pending-view'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { PeerMailItem } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  settleRemovedPairedClient,
  withdrawClientAsksOf
} from '../../../../orchestration/federation/client-asks/client-ask-queue'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'

const ASKER_PANE = 'tab_s:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CLIENT = { pairedDeviceId: 'device_a', authenticatedCallerFingerprint: 'fp_a' }

const Pulled = z.object({
  items: z.array(PeerMailItem),
  clientAsks: z.object({ seenAs: z.string() }).optional()
})

describe('agents here messaging agents on a paired computer', () => {
  let dir: string
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let dispatcher: RpcDispatcher
  let count = 0

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-client-asks-'))
    db = new OrchestrationDb(join(dir, 'server.db'))
    runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue('Build Box')
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_s' ? ASKER_PANE : null
    )
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_s' ? ASKER_PANE : null
    )
    runtime.parts.crew.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function local(method: string, params: Record<string, unknown>) {
    count += 1
    return dispatcher.dispatch({
      id: `${method}_${count}`,
      authToken: 'local',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: `request_${count}`,
      method,
      params
    })
  }

  function fromClient(
    method: string,
    params: Record<string, unknown>,
    options: { signal?: AbortSignal; fingerprint?: string; deviceId?: string } = {}
  ) {
    count += 1
    return dispatcher.dispatch(
      {
        id: `${method}_${count}`,
        authToken: 'client-token',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        method,
        params
      },
      {
        clientKind: 'runtime',
        pairedDeviceId: options.deviceId ?? CLIENT.pairedDeviceId,
        authenticatedCallerFingerprint:
          options.fingerprint ?? CLIENT.authenticatedCallerFingerprint,
        signal: options.signal
      }
    )
  }

  const asks = (session: string, extra: Record<string, unknown> = {}) => ({
    session,
    installationId: 'install_a',
    name: 'Client A',
    ...extra
  })

  async function pull(session = 'session_1', extra: Record<string, unknown> = {}) {
    const response = await fromClient('orchestration.peerMailPull', {
      waitMs: 0,
      clientAsks: asks(session, extra)
    })
    if (!response.ok) {
      throw new Error(JSON.stringify(response))
    }
    return Pulled.parse(response.result)
  }

  const ask = (params: Record<string, unknown> = {}) =>
    local('orchestration.send', {
      from: 'term_s',
      onClient: 'install_a',
      to: 'bot:Literature',
      subject: 'Check the citations',
      body: 'Are they all real?',
      ...params
    })

  // The computer's pull ends because it went away.
  function settleOffline() {
    const gone = new AbortController()
    gone.abort()
    return fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_1') },
      { signal: gone.signal }
    )
  }

  const told = () => db.inbox.getAllMessagesForHandle('term_s').map((message) => message.body)

  it('stays listening between answered pulls and hands the ask over once', async () => {
    await pull()
    const sent = await ask({ type: 'question' })
    expect(sent).toMatchObject({
      ok: true,
      result: {
        client: 'Client A',
        message: { to: 'bot:Literature' },
        next: BOT_REQUEST_UNREAD_NOTE_PAIRED
      }
    })

    const { items, clientAsks } = await pull()
    expect(clientAsks).toEqual({ seenAs: 'fp_a' })
    expect(items).toHaveLength(1)
    expect(items[0]!.kind).toBe('client_ask')
    expect(JSON.parse(items[0]!.payload)).toMatchObject({
      to: 'bot:Literature',
      subject: 'Check the citations',
      type: 'question',
      rootSession: 'term_s'
    })

    await fromClient('orchestration.peerMailAck', {
      acknowledgments: [
        { conversationId: items[0]!.conversationId, throughSequence: items[0]!.sequence }
      ]
    })
    expect((await pull()).items).toEqual([])
  })

  it('settles a question by the request id the computer returns, and a later removal tells no one', async () => {
    await pull()
    await ask({ type: 'question' })
    const [item] = (await pull()).items
    const returned = await fromClient('orchestration.peerMailReturn', {
      items: [
        {
          conversationId: item!.conversationId,
          sequence: 1,
          messageId: 'msg_notice_1',
          kind: 'peer_mail',
          payload: JSON.stringify({
            senderLabel: 'Literature on Client A',
            fromAddress: 'bot:Literature',
            subject: 'Re: Check the citations',
            body: 'Declined on Client A.',
            threadId: item!.messageId,
            notice: { requestId: item!.messageId }
          })
        }
      ]
    })
    expect(returned).toMatchObject({
      ok: true,
      result: {
        acknowledgments: [{ conversationId: item!.conversationId, throughSequence: 1 }],
        gone: []
      }
    })

    settleRemovedPairedClient(runtime, { deviceId: 'device_a', name: 'Client A' })

    expect(told()).toEqual(['Declined on Client A.'])
  })

  /** Asks the computer, which answers; the asker's unread answer. */
  async function askedAndAnswered() {
    await pull()
    await ask({ type: 'question' })
    const [item] = (await pull()).items
    await fromClient('orchestration.peerMailReturn', {
      items: [
        {
          conversationId: item!.conversationId,
          sequence: 1,
          messageId: 'msg_answer',
          kind: 'peer_mail',
          payload: JSON.stringify({
            senderLabel: 'Literature on Client A',
            fromAddress: 'bot:Literature',
            subject: 'Re: Check the citations',
            body: 'All real.',
            threadId: item!.messageId
          })
        }
      ]
    })
    return db.inbox.getUnreadMessages('term_s')[0]!.id
  }

  const reply = (id: string) =>
    local('orchestration.reply', { id, body: 'Thanks.', from: 'term_s' })
  const repliesQueued = () =>
    db.db
      .prepare("SELECT COUNT(*) AS n FROM federation_relay_items WHERE kind = 'client_reply'")
      .get()?.n
  const REFUSED = {
    ok: false,
    error: { code: 'request_mismatch', data: { effectsApplied: false } }
  }

  function restart() {
    runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime.parts.records, 'getLiveTerminalPaneKey').mockReturnValue(ASKER_PANE)
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(ASKER_PANE)
    runtime.parts.crew.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  }

  it('refuses a reply after two re-pairs and a restart, then follows a new ask', async () => {
    const answer = await askedAndAnswered()
    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_2', { previousPairing: 'fp_a' }) },
      { deviceId: 'device_b', fingerprint: 'fp_b' }
    )
    const current = { deviceId: 'device_c', fingerprint: 'fp_c' }
    const pullCurrent = (extra = {}) =>
      fromClient(
        'orchestration.peerMailPull',
        { waitMs: 0, clientAsks: asks('session_3', extra) },
        current
      )
    await pullCurrent({ previousPairing: 'fp_b' })
    restart()

    expect(await reply(answer)).toMatchObject(REFUSED)
    await pullCurrent()
    expect(await reply(answer)).toMatchObject(REFUSED)
    expect(repliesQueued()).toBe(0)
    expect(db.inbox.getUnreadMessages('term_s').map((message) => message.id)).toEqual([answer])

    await ask({ type: 'question', subject: 'New question' })
    restart()
    expect(await reply(answer)).toMatchObject({ ok: true })
    const pulled = await pullCurrent()
    expect(
      Pulled.parse(pulled.ok ? pulled.result : null).items.map((queued) => queued.kind)
    ).toEqual(['client_ask', 'client_reply'])

    db.resets.resetTasks()
    expect(await reply(answer)).toMatchObject({ ok: true })
  })

  it('refuses a reply once the pairing is gone, and keeps one for a computer a copy claimed to replace', async () => {
    const answer = await askedAndAnswered()
    const gone = vi.fn((deviceId: string) => deviceId === 'device_a')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    runtime.parts.host.botShareDevices = {
      isPairingGone: gone
    } as unknown as typeof runtime.parts.host.botShareDevices
    await settleOffline()
    expect(await reply(answer)).toMatchObject(REFUSED)
    expect(repliesQueued()).toBe(0)
    gone.mockReturnValue(false)

    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('copy', { previousPairing: 'fp_a' }) },
      { deviceId: 'device_copy', fingerprint: 'fp_copy' }
    )
    await pull('session_back')
    restart()
    expect(await reply(answer)).toMatchObject({ ok: true })
    expect((await pull('session_later')).items.map((queued) => queued.kind)).toContain(
      'client_reply'
    )
  })

  it('keeps a reply for the offline computer, never a copy sharing its installation id', async () => {
    await pull()
    await ask({ type: 'question' })
    const [item] = (await pull()).items
    await fromClient('orchestration.peerMailReturn', {
      items: [
        {
          conversationId: item!.conversationId,
          sequence: 1,
          messageId: 'msg_answer_4',
          kind: 'peer_mail',
          payload: JSON.stringify({
            senderLabel: 'Literature on Client A',
            fromAddress: 'bot:Literature',
            subject: 'Re: Check the citations',
            body: 'All real.',
            threadId: item!.messageId
          })
        }
      ]
    })
    const [answer] = db.inbox.getUnreadMessages('term_s')
    await settleOffline()
    const copy = { deviceId: 'device_copy', fingerprint: 'fp_copy' }
    const copyPull = () =>
      fromClient('orchestration.peerMailPull', { waitMs: 0, clientAsks: asks('copy') }, copy)
    await copyPull()

    await local('orchestration.reply', { id: answer!.id, body: 'Thanks.', from: 'term_s' })

    const copied = await copyPull()
    expect(Pulled.parse(copied.ok ? copied.result : null).items).toEqual([])
    const items = (await pull('session_back')).items.filter(
      (queued) => queued.messageId !== item!.messageId
    )
    expect(items.map((queued) => queued.kind)).toEqual(['client_reply'])
  })

  it("withdraws a deleted chat's asks: drops the one not taken yet, withdraws the one taken", async () => {
    await pull()
    await ask({ type: 'question' })
    const [taken] = (await pull()).items
    await fromClient('orchestration.peerMailAck', {
      acknowledgments: [{ conversationId: taken!.conversationId, throughSequence: taken!.sequence }]
    })
    await ask({ type: 'question', subject: 'Not taken yet' })

    withdrawClientAsksOf(runtime.parts.orchestration, ['term_s'])

    const items = (await pull()).items
    expect(items.map((item) => [item.kind, JSON.parse(item.payload)])).toEqual([
      ['client_ask_withdraw', { requestId: taken!.messageId }]
    ])
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM peer_questions_out').get()).toEqual({ n: 0 })
  })

  it('handles sends racing a pull starting or ending', async () => {
    // 1. Send racing a pull that just started and is waiting for items wakes it immediately.
    const waitingPull = fromClient('orchestration.peerMailPull', {
      waitMs: 20_000,
      clientAsks: asks('session_race')
    })
    const sent = await ask({ type: 'question', subject: 'Arrived mid-pull' })
    expect(sent).toMatchObject({ ok: true })
    const pulled = await waitingPull
    expect(pulled.ok).toBe(true)
    const items = Pulled.parse(pulled.ok ? pulled.result : null).items
    expect(items.map((item) => JSON.parse(item.payload).subject)).toEqual(['Arrived mid-pull'])
    await fromClient('orchestration.peerMailAck', {
      acknowledgments: [
        { conversationId: items[0]!.conversationId, throughSequence: items[0]!.sequence }
      ]
    })

    // 2. Right after that pull ended ('answered'), a send still succeeds for the immediate next pull.
    expect(await ask({ type: 'question', subject: 'Right after answered pull' })).toMatchObject({
      ok: true
    })
    expect(
      (await pull('session_race')).items.map((item) => JSON.parse(item.payload).subject)
    ).toEqual(['Right after answered pull'])

    // 3. When a pull ends because the caller went away, a send right after fails fast and queues nothing.
    const abort = new AbortController()
    const endingPull = fromClient(
      'orchestration.peerMailPull',
      { waitMs: 20_000, clientAsks: asks('session_race') },
      { signal: abort.signal }
    )
    abort.abort()
    await endingPull
    const afterGone = await ask({ type: 'question', subject: 'Right after abort' })
    expect(afterGone).toMatchObject({
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message:
          "Client A isn't connected right now; nothing was sent. Try again when it's online.",
        data: { effectsApplied: false }
      }
    })
  })
})
