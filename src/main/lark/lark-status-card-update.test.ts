import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('LarkHostService in-place status card updates against FakeLarkServer', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const service of services.splice(0)) {
      service.stop()
      await service.stateStore.flush()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createHarness(
    options: {
      patchError?: { httpStatus: number; code: number; msg: string }
      sendErrors?: { msgType?: string; httpStatus: number; code: number; msg: string }[]
      persistState?: boolean
      outboxRetryBaseMs?: number
      onJournalSent?: (keys: readonly { account: string; deliveryId: string }[]) => void
    } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-card-update-'))
    dirs.push(dir)
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      patchError: options.patchError,
      sendErrors: options.sendErrors
    })
    await server.start()
    servers.push(server)

    const listeners = new Set<ConversationWatchListener>()
    const linked = new Set<string>()
    const starts: { externalId: string; prompt: string }[] = []
    const rows: JournalConnectorReplyRow[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements methods called by LarkBridge
    const seam = {
      watch: (_host: unknown, listener: ConversationWatchListener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: { prompt: string }
      ) => {
        linked.add(key.externalId)
        starts.push({ externalId: key.externalId, prompt: input.prompt })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async () => ({ outcome: 'accepted' as const }),
      answer: async () => ({ outcome: 'accepted' as const }),
      cancel: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam

    const journal: ConnectorReplyJournal = {
      read: async () => [...rows],
      readOwed: async (account) =>
        rows.filter((r) => r.account === account && r.fill !== undefined),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        options.onJournalSent?.(keys)
        for (const k of keys) {
          const idx = rows.findIndex(
            (r) => r.account === k.account && r.deliveryId === k.deliveryId
          )
          if (idx !== -1) {
            rows.splice(idx, 1)
          }
        }
      }
    }

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })

    const statePath = options.persistState ? join(dir, 'lark-state.json') : ':memory:'
    const buildService = () => {
      const s = new LarkHostService({
        userDataPath: dir,
        getBots: () => [makeTestBot({ id: 'bot-scout', name: 'Scout' })],
        seam: () => seam,
        host: () => ({}),
        replyJournal: () => journal,
        credentialStore: credStore,
        stateStore: new LarkStateStore(statePath),
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: () => 1_700_000_000_000,
        outboxRetryBaseMs: options.outboxRetryBaseMs ?? 20
      })
      services.push(s)
      return s
    }
    const service = buildService()
    await service.start()
    await server.waitForClient(APP_SCOUT)

    const waitForPendingCard = (svc: LarkHostService, deliveryId: string) =>
      vi.waitFor(() => {
        const card = svc.stateStore
          .listPendingStatusCards(APP_SCOUT)
          .find((entry) => entry.deliveryIds.includes(deliveryId) && !entry.unsent)
        expect(card).toBeDefined()
        return card!
      })
    const emit = (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    }
    const pushDm = (chatId: string, messageId: string, text: string) =>
      server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: chatId,
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text })
        }
      })
    const pushFill = (
      externalId: string,
      deliveryId: string,
      fill: Partial<NonNullable<JournalConnectorReplyRow['fill']>> & {
        outcome: NonNullable<JournalConnectorReplyRow['fill']>['outcome']
      }
    ) => {
      rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId,
        conversation: { source: 'lark', externalId },
        sessionId: `sess_${deliveryId}`,
        epoch: 'ep_1',
        messageId: `m_${deliveryId}`,
        queued: false,
        fill: { answerDeliveryId: deliveryId, filledAt: 1_700_000_002_000, ...fill }
      })
    }
    return {
      dir,
      statePath,
      server,
      service,
      buildService,
      waitForPendingCard,
      pushDm,
      pushFill,
      starts,
      rows,
      emit
    }
  }

  it('posts a refused card answer as text once, though the first ack is lost', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const prose = 'All checks passed.'
    const refusal = {
      msgType: 'interactive',
      httpStatus: 400,
      code: 230099,
      msg: 'Failed to create card content, ext=ErrCode: 11310; ErrMsg: card table number over limit'
    }
    const sendErrors: (typeof refusal)[] = []
    let acks = 0
    const { server, service, waitForPendingCard, pushDm, pushFill, rows } = await createHarness({
      sendErrors,
      onJournalSent: () => {
        acks += 1
        if (acks === 1) {
          throw new Error('journal_sent_failed')
        }
      }
    })
    await pushDm('oc_refused', 'om_refused', 'Run the checks')
    await waitForPendingCard(service, 'om_refused')
    sendErrors.push(refusal, refusal)
    const start = server.ops.length
    pushFill(larkConversationExternalId(APP_SCOUT, 'oc_refused'), 'om_refused', {
      outcome: 'answered',
      prose
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(rows).toHaveLength(0))
    expect(acks).toBe(2)
    expect(sendErrors).toEqual([])
    const replies = server.ops.slice(start).filter((op) => op.kind === 'send')
    expect(replies.map((op) => op.msgType)).toEqual(['text'])
    expect(replies[0]!.content).toBe(JSON.stringify({ text: prose }))
    expect(replies[0]!.uuid).toMatch(/^act:[0-9a-f]{32}:text$/)
  })

  it('folds status cards and posts new messages on answered, failed, no_answer, >24KB, and group topic turns while keeping Stop in place', async () => {
    const { server, service, waitForPendingCard, pushDm, pushFill, starts, rows, emit } =
      await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_inplace')

    // 1) Normal quick DM answer: folds Thinking/Stop to Done · 2s + POSTs new answer card, zero recalls.
    await pushDm('oc_dm_inplace', 'om_dm_norm', 'hello scout')
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const normCard = server.ops.find(
      (op) => op.kind === 'send' && op.targetId === 'oc_dm_inplace' && op.content?.includes('Stop')
    )!
    pushFill(externalId, 'om_dm_norm', {
      outcome: 'answered',
      prose: 'Hello back!',
      tookMs: 2_000
    })
    service.repliesFilled()
    emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pane:1',
      turnId: 1,
      stopReason: 'success',
      stateOnly: true,
      at: 1_700_000_002_000
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.messageId !== normCard.messageId &&
            op.content?.includes('Hello back!')
        )
      ).toBe(true)
    )
    const normPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === normCard.messageId
    )!
    expect(normPatch.content).not.toContain('"tag":"button"')
    expect(normPatch.content).toContain('Done · 2s')
    expect(normPatch.content).not.toContain('Hello back!')
    const normAnswer = server.ops.find(
      (op) =>
        op.kind === 'send' &&
        op.messageId !== normCard.messageId &&
        op.content?.includes('Hello back!')
    )!
    expect(normAnswer.content).not.toContain('Scout')
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(2)

    // 2) Stop folds in place with no second message; error and no_answer fold + POST new message.
    const outcomes = [
      {
        msgId: 'om_dm_stop',
        outcome: 'cancelled' as const,
        expectedFold: 'Stopped · 10s',
        expectedText: 'Stopped · 10s',
        postsNew: false
      },
      {
        msgId: 'om_dm_err',
        outcome: 'failed' as const,
        expectedFold: 'Failed · 10s',
        expectedText: 'The agent on Orca stopped before it answered. Send again to retry.',
        postsNew: true
      },
      {
        msgId: 'om_dm_empty',
        outcome: 'no_answer' as const,
        expectedFold: 'Done · 10s',
        expectedText: 'No reply was written. Ask again if you still need one.',
        postsNew: true
      }
    ]
    for (const [idx, item] of outcomes.entries()) {
      await pushDm('oc_dm_inplace', item.msgId, `prompt ${idx}`)
      const card = await waitForPendingCard(service, item.msgId)
      const sendsBefore = server.ops.filter((op) => op.kind === 'send').length
      pushFill(externalId, item.msgId, {
        outcome: item.outcome,
        filledAt: 1_700_000_010_000 + idx
      })
      service.repliesFilled()
      await vi.waitFor(() => expect(rows).toEqual([]))
      const patched = server.ops.findLast(
        (op) => op.kind === 'patch' && op.messageId === card.messageId
      )!
      expect(patched.content).toContain(item.expectedFold)
      expect(patched.content).not.toContain('"tag":"button"')
      if (item.postsNew) {
        const newSends = server.ops.filter((op) => op.kind === 'send').slice(sendsBefore)
        expect(newSends).toHaveLength(1)
        expect(newSends[0]!.content).toContain(item.expectedText)
        expect(patched.content).not.toContain(item.expectedText)
      } else {
        expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(sendsBefore)
        expect(patched.content).toContain(item.expectedText)
        expect(patched.content).not.toContain('Stopped on Orca.')
      }
    }

    // 3) >24KB answer folds the status card and POSTs a new preview card + reply.md file.
    await pushDm('oc_dm_inplace', 'om_dm_long', 'write a very long report')
    const longCard = await waitForPendingCard(service, 'om_dm_long')
    const sendsBeforeLong = server.ops.filter((op) => op.kind === 'send').length
    pushFill(externalId, 'om_dm_long', {
      outcome: 'answered',
      prose: 'L'.repeat(26_000),
      tookMs: 6_000,
      filledAt: 1_700_000_020_000
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(server.ops.some((op) => op.msgType === 'file')).toBe(true))
    const longPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === longCard.messageId
    )!
    expect(longPatch.content).toContain('Done · 6s')
    expect(longPatch.content).not.toContain('reply.md')
    expect(longPatch.content).not.toContain('"tag":"button"')
    const longNewSends = server.ops.filter((op) => op.kind === 'send').slice(sendsBeforeLong)
    expect(longNewSends.map((op) => op.msgType)).toEqual(['interactive', 'file'])
    expect(longNewSends[0]!.content).toContain('reply.md')

    // 4) Group @mention topic folds the initial threaded status card and POSTs the answer as a reply in the same topic.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_inplace',
        thread_id: 'omt_grp_inplace',
        chat_id: 'oc_grp_1',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 check build' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(starts.some((s) => s.prompt === 'check build')).toBe(true))
    const grpExternalId = starts.find((s) => s.prompt === 'check build')!.externalId
    const grpCard = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_grp_inplace'
    )!
    pushFill(grpExternalId, 'om_grp_inplace', {
      outcome: 'answered',
      prose: 'Build is green.',
      tookMs: 3_000,
      filledAt: 1_700_000_030_000
    })
    service.repliesFilled()
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_grp_inplace' &&
            op.messageId !== grpCard.messageId &&
            op.replyInThread === true &&
            op.content?.includes('Build is green.')
        )
      ).toBe(true)
    )
    expect(
      server.ops.some(
        (op) =>
          op.kind === 'patch' &&
          op.messageId === grpCard.messageId &&
          op.content?.includes('Done · 3s')
      )
    ).toBe(true)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('falls back to recall plus a new card when PATCH fails so no answer is lost', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, pushDm, pushFill, starts } = await createHarness({
      patchError: {
        httpStatus: 400,
        code: 230031,
        msg: 'Message can only be modified within 14 days after sending.'
      }
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_patch_fail')

    await pushDm('oc_dm_patch_fail', 'om_dm_pf', 'answer even if patch fails')
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const statusCard = server.ops.find(
      (op) => op.kind === 'send' && op.targetId === 'oc_dm_patch_fail'
    )!

    pushFill(externalId, 'om_dm_pf', {
      outcome: 'answered',
      prose: 'Fallback answer delivered.',
      tookMs: 3_000,
      filledAt: 1_700_000_003_000
    })
    service.repliesFilled()

    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.messageId !== statusCard.messageId &&
            op.content?.includes('Fallback answer delivered.')
        )
      ).toBe(true)
    )
    expect(
      server.ops.filter((op) => op.kind === 'delete' && op.messageId === statusCard.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'patch')).toEqual([])
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('status card update failed'),
      expect.objectContaining({ appId: APP_SCOUT, messageId: statusCard.messageId })
    )
  })

  it('does not post a second summary card when a >24KB reply.md send fails after the status card was folded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, pushDm, pushFill, starts, rows } = await createHarness({
      persistState: true,
      sendErrors: [{ msgType: 'file', httpStatus: 503, code: 503, msg: 'service unavailable' }]
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_b1')

    await pushDm('oc_dm_b1', 'om_dm_b1', 'write a long report')
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const statusCard = server.ops.find((op) => op.kind === 'send' && op.targetId === 'oc_dm_b1')!

    pushFill(externalId, 'om_dm_b1', {
      outcome: 'answered',
      prose: 'R'.repeat(26_000),
      tookMs: 5_000,
      filledAt: 1_700_000_005_000
    })
    service.repliesFilled()

    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.kind === 'send' && op.msgType === 'file')).toBe(true)
    )
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() => expect(service.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([]))

    // One fold PATCH + two interactive sends (Thinking + preview) + one reply.md file, zero recalls.
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === statusCard.messageId)
    ).toHaveLength(1)
    expect(
      server.ops.filter((op) => op.kind === 'send' && op.msgType === 'interactive')
    ).toHaveLength(2)
    expect(server.ops.filter((op) => op.kind === 'send' && op.msgType === 'file')).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('does not double an answer when journal.sent fails or the app restarts right after fold + post', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let failSentCount = 1
    let blockSent = false
    const crashAckReached = Promise.withResolvers<void>()
    const { server, service, buildService, waitForPendingCard, pushDm, pushFill, starts, rows } =
      await createHarness({
        persistState: true,
        onJournalSent: () => {
          if (failSentCount > 0) {
            failSentCount -= 1
            throw new Error('journal_sent_failed')
          }
          if (blockSent) {
            crashAckReached.resolve()
            throw new Error('simulated_crash_before_ack')
          }
        }
      })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_b2')

    // 1) In-process retry after journal.sent throws once: retry skips re-patching and uuid deduplicates the answer card.
    await pushDm('oc_dm_b2', 'om_dm_b2_retry', 'first question')
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const card1 = server.ops.find((op) => op.kind === 'send' && op.targetId === 'oc_dm_b2')!

    pushFill(externalId, 'om_dm_b2_retry', {
      outcome: 'answered',
      prose: 'Delivered once after journal retry.',
      tookMs: 2_000
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() => expect(service.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([]))
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card1.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(2)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])

    // 2) Process stops right after fold + post before journal.sent succeeds, then a fresh LarkHostService boots from disk.
    await pushDm('oc_dm_b2', 'om_dm_b2_crash', 'second question')
    const card2 = await waitForPendingCard(service, 'om_dm_b2_crash')

    blockSent = true
    pushFill(externalId, 'om_dm_b2_crash', {
      outcome: 'answered',
      prose: 'Delivered once across restart.',
      tookMs: 3_000,
      filledAt: 1_700_000_006_000
    })
    service.repliesFilled()
    await crashAckReached.promise
    service.stop()
    await service.stateStore.flush()
    expect(rows).toHaveLength(1)
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card2.messageId)
    ).toHaveLength(1)

    blockSent = false
    const restarted = buildService()
    await restarted.start()
    await server.waitForClient(APP_SCOUT)
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() =>
      expect(restarted.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([])
    )

    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card2.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(4)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('resumes after a restart between fold and post without re-patching or losing the answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const sendErrors: { msgType?: string; httpStatus: number; code: number; msg: string }[] = []
    const { server, service, buildService, waitForPendingCard, pushDm, pushFill, rows } =
      await createHarness({ persistState: true, sendErrors, outboxRetryBaseMs: 60_000 })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_mid')

    await pushDm('oc_dm_mid', 'om_dm_mid', 'third question')
    const card = await waitForPendingCard(service, 'om_dm_mid')
    // Next POST (the new answer card) fails transiently with 503 after the fold PATCH succeeds.
    sendErrors.push({
      msgType: 'interactive',
      httpStatus: 503,
      code: 503,
      msg: 'unavailable before restart'
    })
    pushFill(externalId, 'om_dm_mid', {
      outcome: 'answered',
      prose: 'Posted after restart between fold and post.',
      tookMs: 5_000,
      filledAt: 1_700_000_005_000
    })
    service.repliesFilled()

    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) => op.kind === 'patch' && op.messageId === card.messageId)
      ).toHaveLength(1)
    )
    await vi.waitFor(() => expect(sendErrors).toHaveLength(0))
    service.stop()
    await service.stateStore.flush()
    expect(rows).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)

    const restarted = buildService()
    await restarted.start()
    await server.waitForClient(APP_SCOUT)
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() =>
      expect(restarted.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([])
    )
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card.messageId)
    ).toHaveLength(1)
    const answerSends = server.ops.filter(
      (op) => op.kind === 'send' && op.messageId !== card.messageId
    )
    expect(answerSends).toHaveLength(1)
    expect(answerSends[0]!.content).toContain('Posted after restart between fold and post.')
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('does not ack or recall a folded status card when persisting patch confirmation fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { statePath, server, service, waitForPendingCard, pushDm, pushFill, rows } =
      await createHarness({ persistState: true })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_disk_fail')

    await pushDm('oc_dm_disk_fail', 'om_dm_disk_fail', 'check durability')
    const card = await waitForPendingCard(service, 'om_dm_disk_fail')
    await service.stateStore.flush()

    // Let pre-PATCH flush succeed, then break disk writes during the post-PATCH confirmation flush.
    const realFlush = service.stateStore.flush.bind(service.stateStore)
    let strictFlushCalls = 0
    vi.spyOn(service.stateStore, 'flush').mockImplementation(async (options) => {
      if (options?.throwOnError) {
        strictFlushCalls += 1
        if (strictFlushCalls === 2) {
          rmSync(statePath, { force: true })
          mkdirSync(statePath)
        }
      }
      return realFlush(options)
    })

    pushFill(externalId, 'om_dm_disk_fail', {
      outcome: 'answered',
      prose: 'Answer written even when disk glitches.',
      tookMs: 2_000
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(strictFlushCalls).toBeGreaterThanOrEqual(3))
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.kind === 'patch' && op.messageId === card.messageId)).toBe(
        true
      )
    )
    // While disk writes fail, the row stays unacked and the folded card is never recalled or doubled.
    expect(rows).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)

    // Restoring writability lets the retry flush confirmation, post the answer card once, and ack cleanly.
    rmdirSync(statePath)
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() => expect(service.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([]))
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(2)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('handles pre-restart legacy pending cards (unpatched folds+posts; older-build already-patched skips double-post)', async () => {
    const { statePath, server, service, buildService, pushFill, rows } = await createHarness({
      persistState: true
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_legacy')

    service.stop()
    await service.stateStore.flush()
    const { writeFileSync } = await import('node:fs')
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        threads: [],
        seenPeople: [],
        seenMessages: [],
        pendingStatusCards: [
          {
            appId: APP_SCOUT,
            externalId,
            messageId: 'om_legacy_card_1',
            deliveryIds: ['om_dm_legacy'],
            createdAt: 1_700_000_000_000
          },
          {
            appId: APP_SCOUT,
            externalId,
            messageId: 'om_legacy_done_2',
            deliveryIds: ['om_dm_legacy_done'],
            createdAt: 1_700_000_000_100,
            patchedAnswerDeliveryId: 'om_dm_legacy_done',
            patchConfirmed: true
          }
        ]
      })
    )

    pushFill(externalId, 'om_dm_legacy', {
      outcome: 'answered',
      prose: 'Delivered cleanly after pre-restart card.',
      tookMs: 4_000,
      filledAt: 1_700_000_004_000
    })
    pushFill(externalId, 'om_dm_legacy_done', {
      outcome: 'answered',
      prose: 'Already patched by older build.',
      tookMs: 4_000,
      filledAt: 1_700_000_004_100
    })

    const restarted = buildService()
    await restarted.start()
    await server.waitForClient(APP_SCOUT)
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() =>
      expect(restarted.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([])
    )

    const patch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === 'om_legacy_card_1'
    )!
    expect(patch).toBeDefined()
    expect(JSON.parse(patch.content!)).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: expect.objectContaining({ content: 'Done · 4s' })
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
            text: expect.objectContaining({ tag: 'plain_text', content: 'Done · 4s', lines: 1 })
          }
        ]
      }
    })
    const sends = server.ops.filter((op) => op.kind === 'send')
    expect(sends).toHaveLength(1)
    expect(sends[0]!.content).toContain('Delivered cleanly after pre-restart card.')
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === 'om_legacy_done_2')
    ).toEqual([])
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })
})
