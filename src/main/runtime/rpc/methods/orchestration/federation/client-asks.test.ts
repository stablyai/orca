import { mkdtempSync, rmSync } from 'node:fs'
import { BOT_REQUEST_UNREAD_NOTE_PAIRED } from '../../../../../bots/bot-request-pending-view'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { PeerMailItem } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { AGENT_MAIL_ANSWER_RULE } from '../../../../../../shared/orchestration/mailbox/agent-status-rule'
import { formatPairedClient } from '../../../../../../shared/bot-roster'
import {
  botRequestCardOf,
  botRequestCardText
} from '../../../../../../shared/bots/bot-request-card'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { botRulesBlock } from '../../../../../bots/bot-preamble'
import { writeInChat } from '../../../../../bots/bot-chat-status-line'
import {
  formatCliError,
  formatOrchestrationErrorLine
} from '../../../../../../cli/output/cli-error'
import { attachMutationRecovery } from '../../../../../../cli/runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../../../../../../cli/runtime/connection/types'
import { orchestrationMutationRecoveryError } from '../../../../../../cli/orchestration/recovery/orchestration-mutation-recovery'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  peerMailRelayEnvironments,
  peerMailRelayWants
} from '../../../../orchestration/federation/peer-mail/peer-mail-relay-environments'
import { CLIENT_ROSTER_LIVE_MS } from '../../../../orchestration/federation/client-asks/client-ask-listeners'
import {
  settleRemovedPairedClient,
  withdrawClientAsksOf
} from '../../../../orchestration/federation/client-asks/client-ask-queue'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { sendClientAsk } from '../messaging/client-ask-send'

vi.mock('../../../../../bots/bot-chat-status-line', () => ({ writeInChat: vi.fn() }))
vi.mock('../messaging/peer-mail-sending-askers', () => ({
  peerMailSendingAskers: vi.fn(async () => undefined)
}))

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
    vi.spyOn(runtime, 'readMachineName').mockReturnValue('Build Box')
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_s' ? ASKER_PANE : null
    )
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_s' ? ASKER_PANE : null
    )
    runtime.setOrchestrationDb(db)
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

  const told = () => db.getAllMessagesForHandle('term_s').map((message) => message.body)

  it('fails at once as offline when the computer is not pulling, and queues nothing', async () => {
    const sent = await ask()

    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'remote_runtime_unavailable', data: { effectsApplied: false } }
    })
    expect(
      db.listPeerConversationIdsWithPendingReplies('fp_a', 'client:device_a/install_a')
    ).toEqual([])
  })

  it('receipts a status ask to a bot as before, with no unread note', async () => {
    await pull()
    const sent = await ask()
    expect(sent).toMatchObject({ ok: true })
    expect(JSON.stringify(sent)).not.toContain(BOT_REQUEST_UNREAD_NOTE_PAIRED)
  })

  it('promises the unread note only on a question to a bot there', async () => {
    await pull()
    const sent = await ask({ type: 'question', to: 'term_remote' })
    expect(sent).toMatchObject({ ok: true })
    expect(JSON.stringify(sent)).not.toContain(BOT_REQUEST_UNREAD_NOTE_PAIRED)
  })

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

  it('goes offline when a pull ends because the computer went away, but not for an older session', async () => {
    await pull('session_1')
    const older = new AbortController()
    const waiting = fromClient(
      'orchestration.peerMailPull',
      { waitMs: 20_000, clientAsks: asks('session_1') },
      { signal: older.signal }
    )
    // A reconnect starts a newer session while the older pull still waits.
    await pull('session_2')
    older.abort()
    await waiting
    expect(await ask()).toMatchObject({ ok: true })

    const current = new AbortController()
    const pending = fromClient(
      'orchestration.peerMailPull',
      { waitMs: 20_000, clientAsks: asks('session_2') },
      { signal: current.signal }
    )
    current.abort()
    await pending
    expect(await ask()).toMatchObject({ ok: false, error: { code: 'remote_runtime_unavailable' } })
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

  it('tells a waiting asker once when the computer is removed, and it stops listening', async () => {
    await pull()
    await ask({ type: 'question' })

    settleRemovedPairedClient(runtime, { deviceId: 'device_a', name: 'Client A' })
    settleRemovedPairedClient(runtime, { deviceId: 'device_a', name: 'Client A' })

    expect(told()).toHaveLength(1)
    expect(told()[0]).toMatch(
      /^Client A was removed from this Orca's paired computers\. Your question msg_/
    )
    expect(await ask()).toMatchObject({ ok: false, error: { code: 'remote_runtime_unavailable' } })
  })

  it('on a re-pair, tells only askers of the pairing the computer names, not a copy sharing its id', async () => {
    await pull()
    await ask({ type: 'question' })
    // A second computer carrying a copied installation id pulls under its own pairing.
    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('copy_session') },
      { deviceId: 'device_copy', fingerprint: 'fp_copy' }
    )
    expect(told()).toEqual([])

    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_new', { previousPairing: 'fp_a' }) },
      { deviceId: 'device_a2', fingerprint: 'fp_a2' }
    )

    expect(told()).toHaveLength(1)
    expect(told()[0]).toMatch(/^The pairing with Client A was re-made\./)
  })

  it('queues a reply to the computer agent as a reply, not a new ask', async () => {
    await pull()
    await ask({ type: 'question' })
    const [item] = (await pull()).items
    await fromClient('orchestration.peerMailReturn', {
      items: [
        {
          conversationId: item!.conversationId,
          sequence: 1,
          messageId: 'msg_answer_1',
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
    const [answer] = db.getUnreadMessages('term_s')

    const replied = await local('orchestration.reply', {
      id: answer!.id,
      body: 'Thanks.',
      from: 'term_s'
    })

    expect(replied).toMatchObject({ ok: true })
    const items = (await pull()).items.filter((queued) => queued.messageId !== item!.messageId)
    expect(items.map((queued) => queued.kind)).toEqual(['client_reply'])
    expect(JSON.parse(items[0]!.payload)).toMatchObject({ to: 'bot:Literature', body: 'Thanks.' })
  })

  it('on a re-pair that keeps its device, tells only questions of the older pairing', async () => {
    await pull()
    await ask({ type: 'question' })
    const repaired = { deviceId: 'device_a', fingerprint: 'fp_a2' }
    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_2') },
      repaired
    )
    await ask({ type: 'question', subject: 'Second question' })

    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_3', { previousPairing: 'fp_a' }) },
      repaired
    )

    expect(told()).toHaveLength(1)
    const pending = await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_3') },
      repaired
    )
    expect(
      Pulled.parse(pending.ok ? pending.result : null).items.map(
        (item) => JSON.parse(item.payload).subject
      )
    ).toEqual(['Second question'])
  })

  it('queues a reply under the pairing the computer pulls with after a re-pair', async () => {
    await pull()
    await ask({ type: 'question' })
    const [item] = (await pull()).items
    await fromClient('orchestration.peerMailReturn', {
      items: [
        {
          conversationId: item!.conversationId,
          sequence: 1,
          messageId: 'msg_answer_2',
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
    const [answer] = db.getUnreadMessages('term_s')
    const repaired = { deviceId: 'device_a2', fingerprint: 'fp_a2' }
    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_2', { previousPairing: 'fp_a' }) },
      repaired
    )
    // That session ends, and the next one no longer names the pairing it replaced.
    const gone = new AbortController()
    gone.abort()
    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_2') },
      { ...repaired, signal: gone.signal }
    )
    await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_3') },
      repaired
    )

    await local('orchestration.reply', { id: answer!.id, body: 'Thanks.', from: 'term_s' })

    const pulled = await fromClient(
      'orchestration.peerMailPull',
      { waitMs: 0, clientAsks: asks('session_3') },
      repaired
    )
    expect(
      Pulled.parse(pulled.ok ? pulled.result : null).items.map((queued) => queued.kind)
    ).toEqual(['client_reply'])
  })

  it('queues a reply while the computer is offline, for its next pull', async () => {
    await pull()
    await ask({ type: 'question' })
    const [item] = (await pull()).items
    await fromClient('orchestration.peerMailReturn', {
      items: [
        {
          conversationId: item!.conversationId,
          sequence: 1,
          messageId: 'msg_answer_3',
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
    const [answer] = db.getUnreadMessages('term_s')
    await settleOffline()

    const replied = await local('orchestration.reply', {
      id: answer!.id,
      body: 'Thanks.',
      from: 'term_s'
    })

    expect(replied).toMatchObject({ ok: true })
    const items = (await pull('session_back')).items.filter(
      (queued) => queued.messageId !== item!.messageId
    )
    expect(items.map((queued) => queued.kind)).toEqual(['client_reply'])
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
    const [answer] = db.getUnreadMessages('term_s')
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

  it('refuses an empty computer instead of sending the mail here', async () => {
    const sent = await ask({ onClient: '' })

    expect(sent).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(db.getInbox(10)).toEqual([])
  })

  it("withdraws a deleted chat's asks: drops the one not taken yet, withdraws the one taken", async () => {
    await pull()
    await ask({ type: 'question' })
    const [taken] = (await pull()).items
    await fromClient('orchestration.peerMailAck', {
      acknowledgments: [{ conversationId: taken!.conversationId, throughSequence: taken!.sequence }]
    })
    await ask({ type: 'question', subject: 'Not taken yet' })

    withdrawClientAsksOf(runtime, ['term_s'])

    const items = (await pull()).items
    expect(items.map((item) => [item.kind, JSON.parse(item.payload)])).toEqual([
      ['client_ask_withdraw', { requestId: taken!.messageId }]
    ])
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM peer_questions_out').get()).toEqual({ n: 0 })
  })

  it('never starts a pull loop toward a paired computer', async () => {
    await pull()
    await ask()

    expect([...peerMailRelayEnvironments(db)]).toEqual([])
    expect(db.listHomePeerMailEnvironments()).toEqual([])
    expect(peerMailRelayWants(db, 'client:device_a/install_a')).toBe(false)
  })

  it('fails fast after the lease expires, delivers already-queued items on reconnect, and becomes reachable on the first pull', async () => {
    let clockMs = 10_000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => clockMs)
    try {
      await pull('session_online')
      // Queue one ask while the computer is online.
      const queuedOnline = await ask({ type: 'question', subject: 'Queued while online' })
      expect(queuedOnline).toMatchObject({ ok: true })

      // Computer silently drops off past the 60s lease (no leave, no abort).
      clockMs += CLIENT_ROSTER_LIVE_MS + 1
      const refused = await ask({ type: 'question', subject: 'Sent while offline' })
      expect(refused).toMatchObject({
        ok: false,
        error: {
          code: 'remote_runtime_unavailable',
          message:
            "Client A isn't connected right now; nothing was sent. Try again when it's online.",
          data: { effectsApplied: false }
        }
      })
      // Only the first ask is queued; the refused send wrote neither relay row nor pending question.
      expect(
        db.db
          .prepare("SELECT COUNT(*) AS n FROM federation_relay_items WHERE direction = 'to_worker'")
          .get()
      ).toEqual({ n: 1 })
      expect(db.db.prepare('SELECT COUNT(*) AS n FROM peer_questions_out').get()).toEqual({ n: 1 })

      // On reconnect, the first pull delivers the already-queued ask AND makes the computer reachable again.
      const reconnected = await pull('session_reconnected')
      expect(reconnected.items.map((item) => JSON.parse(item.payload).subject)).toEqual([
        'Queued while online'
      ])
      await fromClient('orchestration.peerMailAck', {
        acknowledgments: [
          {
            conversationId: reconnected.items[0]!.conversationId,
            throughSequence: reconnected.items[0]!.sequence
          }
        ]
      })

      const afterReconnect = await ask({ type: 'question', subject: 'After reconnect' })
      expect(afterReconnect).toMatchObject({ ok: true })
      const secondPull = await pull('session_reconnected')
      expect(secondPull.items.map((item) => JSON.parse(item.payload).subject)).toEqual([
        'After reconnect'
      ])
    } finally {
      clock.mockRestore()
    }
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

  it('handles server restart and client restart cleanly while preserving queued items', async () => {
    // Queue an ask while online, then restart the server (fresh runtime + reopened SQLite DB).
    await pull('session_before_restart')
    expect(await ask({ type: 'question', subject: 'Before server restart' })).toMatchObject({
      ok: true
    })
    const dbPath = join(dir, 'server.db')
    db.close()

    db = new OrchestrationDb(dbPath)
    runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime, 'readMachineName').mockReturnValue('Build Box')
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_s' ? ASKER_PANE : null
    )
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_s' ? ASKER_PANE : null
    )
    runtime.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })

    // Right after server restart, before the computer pulls again, sends fail fast and queue nothing.
    const beforePull = await ask({ type: 'question', subject: 'During server restart' })
    expect(beforePull).toMatchObject({
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message:
          "install_a isn't connected right now; nothing was sent. Try again when it's online.",
        data: { effectsApplied: false }
      }
    })

    // Client pulls (or restarts with a brand-new session): receives the pre-restart item and becomes reachable.
    const afterRestartPull = await pull('session_after_client_restart')
    expect(afterRestartPull.items.map((item) => JSON.parse(item.payload).subject)).toEqual([
      'Before server restart'
    ])
    await fromClient('orchestration.peerMailAck', {
      acknowledgments: [
        {
          conversationId: afterRestartPull.items[0]!.conversationId,
          throughSequence: afterRestartPull.items[0]!.sequence
        }
      ]
    })
    expect(await ask({ type: 'question', subject: 'After both restarts' })).toMatchObject({
      ok: true
    })
    expect(
      (await pull('session_after_client_restart')).items.map(
        (item) => JSON.parse(item.payload).subject
      )
    ).toEqual(['After both restarts'])
  })

  it('uses plain words when the relay queue is full, keeps the 256-item cap, and drains on pull', async () => {
    await pull('session_full')
    for (let index = 0; index < 256; index += 1) {
      const queued = await ask({ subject: `Item ${index}` })
      expect(queued).toMatchObject({ ok: true })
    }

    const overflow = await ask({ subject: 'Item 256' })
    expect(overflow).toMatchObject({
      ok: false,
      error: {
        code: 'relay_quota_exceeded',
        message:
          "Messages waiting for that computer are full; nothing was sent. They'll be delivered when it reconnects.",
        data: { effectsApplied: false }
      }
    })
    if (!overflow.ok) {
      expect(overflow.error.message).not.toContain('Federated Dispatch')
    }

    // Existing queued rows still drain when the client pulls.
    const firstPage = await pull('session_full')
    expect(firstPage.items).toHaveLength(50)
  })

  it('surfaces the new offline and queue-full errors cleanly in CLI, chat cards, and agent copy', async () => {
    // 1. CLI formatting and mutation recovery pass both errors straight through with no unknown-outcome wrapper.
    const offlineCli = orchestrationMutationRecoveryError(
      attachMutationRecovery(
        new RuntimeClientError(
          'remote_runtime_unavailable',
          "Client A isn't connected right now; nothing was sent. Try again when it's online.",
          { effectsApplied: false }
        ),
        'req-1',
        ['orca', 'orchestration', 'send', '--on-client', 'install_a']
      )
    )
    expect(formatCliError(offlineCli)).toBe(
      "Client A isn't connected right now; nothing was sent. Try again when it's online."
    )
    expect(
      formatOrchestrationErrorLine('remote_runtime_unavailable', formatCliError(offlineCli))
    ).toBe(
      "error: remote_runtime_unavailable: Client A isn't connected right now; nothing was sent. Try again when it's online."
    )

    const fullCli = orchestrationMutationRecoveryError(
      attachMutationRecovery(
        new RuntimeClientError(
          'relay_quota_exceeded',
          "Messages waiting for that computer are full; nothing was sent. They'll be delivered when it reconnects.",
          { effectsApplied: false }
        ),
        'req-2',
        ['orca', 'orchestration', 'send', '--on-client', 'install_a']
      )
    )
    expect(formatCliError(fullCli)).toBe(
      "Messages waiting for that computer are full; nothing was sent. They'll be delivered when it reconnects."
    )

    // 2. Chat card written when a stale lone listener fails fast records the refusal and computer name.
    vi.mocked(writeInChat).mockClear()
    let clockMs = 50_000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => clockMs)
    try {
      await pull('session_card')
      clockMs += CLIENT_ROSTER_LIVE_MS + 1
      const chatSessionId = parseOrcaSessionAddress(
        'orca_session_id:11111111-1111-4111-8111-111111111111'
      )!
      await expect(
        sendClientAsk({
          params: {
            onClient: 'install_a',
            to: 'bot:Literature',
            type: 'question',
            subject: 'Check the citations',
            body: 'Are they all real?'
          },
          runtime,
          orchestrationCaller: {
            sessionId: chatSessionId,
            orcaSessionId: chatSessionId,
            workspaceId: 'ws-chat-1',
            address: `orca_session_id:${chatSessionId}`,
            terminalHandle: null,
            paneKey: null
          },
          attestedCaller: undefined,
          orchestrationMutation: undefined,
          recordMutationReceipt: undefined
        })
      ).rejects.toMatchObject({
        code: 'remote_runtime_unavailable',
        message: "Client A isn't connected right now; nothing was sent. Try again when it's online."
      })
      const cardBody = vi.mocked(writeInChat).mock.calls[0]?.[1]
      const card = cardBody ? botRequestCardOf(cardBody) : null
      expect(card).toMatchObject({
        toBotId: 'Literature',
        refusal: 'remote_runtime_unavailable',
        client: { installationId: 'install_a', computer: 'Client A' }
      })
      expect(card?.messageId).toBeUndefined()
      expect(botRequestCardText(card!)).toBe(
        'Not sent to Literature on Client A: Check the citations'
      )
    } finally {
      clock.mockRestore()
    }

    // 3. Agent-facing wording says replies can be repeated and paired computers appear only while connected.
    expect(AGENT_MAIL_ANSWER_RULE).not.toContain('answer once')
    expect(AGENT_MAIL_ANSWER_RULE).toContain('reply to the same message id again')
    expect(botRulesBlock('claude')).toContain('paired computers appear only while connected')
    expect(formatPairedClient({ name: 'Client A', onClient: 'install_a', bots: [] })).toContain(
      'Paired computers appear only while connected.'
    )
  })
})
