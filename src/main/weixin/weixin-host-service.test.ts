import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { notifyConnectorRepliesFilled } from '../external-conversations/connector-replies-filled'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import type { WeixinMessage } from './weixin-api-types'
import { WeixinCredentialStore } from './weixin-credential-store'
import { WeixinHostService } from './weixin-host-service'
import { weixinDeliveryId } from './weixin-addressing'
import { weixinReplyAccount } from './weixin-reply-drain'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000
const TOKEN = 'fake-ilink-bot-token-0123456789'

type HarnessCall = { kind: 'start' | 'send'; externalId: string; deliveryId: string }

type SeamHold = {
  deliveryId: string
  reached: boolean
  waiters: (() => void)[]
  release: () => void
}

/** One outbox page read, held open so a fill can land while the drain that read it runs. */
type ReadHold = {
  horizon: JournalConnectorReplyRow[] | null
  release: (() => void) | null
}

type Harness = {
  fake: FakeWeixinServer
  baseUrl: string
  dir: string
  bot: Bot
  credentialStore: WeixinCredentialStore
  stateStorePath: string
  seam: ExternalConversationSeam
  owed: JournalConnectorReplyRow[]
  acked: string[]
  starts: { externalId: string; deliveryId: string }[]
  calls: HarnessCall[]
  sentProblems: string[]
  clock: { now: number }
  hold: SeamHold
  makeHost: () => WeixinHostService
  /** The turn ended with the outbox as it stands now; the next page read holds at that horizon. */
  holdNextRead: () => void
  readHeld: () => boolean
  releaseRead: () => void
  /** A turn-ended the seam would tell: a delivery's own turn, so no mirror. */
  emitTurnEnded: () => void
}

const dummyHost = (): ExternalConversationHost => ({})

function makeBot(): Bot {
  return BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: NOW,
    updatedAt: NOW
  })
}

function ownerMessage(patch: Partial<WeixinMessage> = {}): WeixinMessage {
  return {
    message_id: 501,
    from_user_id: 'wxid_owner',
    message_type: 1,
    context_token: 'ctx-1',
    item_list: [{ type: 1, text_item: { text: 'summarise the branch' } }],
    ...patch
  }
}

describe('WeixinHostService', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  async function harness(options?: {
    ownerUserId?: string
    startShouldThrow?: boolean[]
    /** Blocks the seam call for that delivery until the test releases it, for controlled races. */
    holdDelivery?: string
  }): Promise<Harness> {
    const fake = new FakeWeixinServer()
    const baseUrl = await fake.start()
    cleanups.push(() => fake.close())
    const dir = mkdtempSync(join(tmpdir(), 'weixin-host-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const credentialStore = new WeixinCredentialStore(join(dir, 'accounts.enc'))
    const stateStorePath = join(dir, 'state.json')
    const owed: JournalConnectorReplyRow[] = []
    const acked: string[] = []
    const starts: { externalId: string; deliveryId: string; prompt: string }[] = []
    const calls: HarnessCall[] = []
    const sentProblems: string[] = []
    const clock = { now: NOW }
    const hold: SeamHold = {
      deliveryId: options?.holdDelivery ?? '',
      reached: false,
      waiters: [],
      release: () => {
        hold.reached = true
        for (const wake of hold.waiters.splice(0)) {
          wake()
        }
      }
    }
    const gate = async (deliveryId: string): Promise<void> => {
      if (!hold.deliveryId || deliveryId !== hold.deliveryId) {
        return
      }
      if (hold.reached) {
        return
      }
      await new Promise<void>((resolve) => {
        hold.waiters.push(resolve)
      })
    }
    const knownDeliveries = new Set<string>()
    const readHold: ReadHold = { horizon: null, release: null }
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => {
        const horizon = readHold.horizon
        if (!horizon) {
          return [...owed]
        }
        // The page this drain read, fixed at the moment it asked: a later fill is not on it.
        readHold.horizon = null
        await new Promise<void>((resolve) => {
          readHold.release = resolve
        })
        return horizon
      },
      sent: async (keys) => {
        for (const key of keys) {
          acked.push(key.deliveryId)
          const index = owed.findIndex((entry) => entry.deliveryId === key.deliveryId)
          if (index !== -1) {
            owed.splice(index, 1)
          }
        }
      }
    }
    const shouldThrow = [...(options?.startShouldThrow ?? [])]
    const linked = new Set<string>()
    const watched: ((event: unknown) => void)[] = []
    const seamStub = {
      receipts: {
        known: (_key: unknown, deliveryId: string) => knownDeliveries.has(deliveryId)
      },
      watch: (_host: unknown, listener: (event: unknown) => void) => {
        watched.push(listener)
        return () => {
          const index = watched.indexOf(listener)
          if (index !== -1) {
            watched.splice(index, 1)
          }
        }
      },
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: 's-1', worktreeId: 'ws-scout' } : null,
      send: async (
        _h: unknown,
        key: { externalId: string },
        _id: string,
        input: { prompt: string }
      ) => {
        calls.push({ kind: 'send', externalId: key.externalId, deliveryId: _id })
        starts.push({ externalId: key.externalId, deliveryId: _id, prompt: input.prompt })
        knownDeliveries.add(_id)
        await gate(_id)
        return { outcome: 'accepted' as const }
      },
      start: async (
        _h: unknown,
        key: { externalId: string },
        deliveryId: string,
        input: { prompt: string }
      ) => {
        if (shouldThrow.shift()) {
          throw new Error('seam start failed')
        }
        linked.add(key.externalId)
        calls.push({ kind: 'start', externalId: key.externalId, deliveryId })
        starts.push({ externalId: key.externalId, deliveryId, prompt: input.prompt })
        knownDeliveries.add(deliveryId)
        await gate(deliveryId)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members the bridge calls are faked
    const seam = seamStub as unknown as ExternalConversationSeam
    const bot = makeBot()
    const host = () =>
      new WeixinHostService({
        userDataPath: dir,
        getBots: () => [bot],
        seam: () => seam,
        host: dummyHost,
        replyJournal: () => journal,
        credentialStore,
        stateStore: new WeixinStateStore(stateStorePath, { persistDebounceMs: 0 }),
        apiBaseUrl: baseUrl,
        allowLoopbackBase: true,
        now: () => clock.now,
        updateBot: async (id, updater) => {
          if (id === bot.id) {
            Object.assign(bot, updater(bot))
          }
        }
      })
    const seedOwner = options?.ownerUserId ?? 'wxid_owner'
    await credentialStore.saveAccount({
      ilinkBotId: 'ilink-1',
      botToken: TOKEN,
      baseUrl: 'https://ilinkai.weixin.qq.com',
      botId: 'bot-scout',
      ...(seedOwner ? { ownerUserId: seedOwner } : {}),
      scanUserId: 'wxid_scan_hint'
    })
    return {
      fake,
      baseUrl,
      dir,
      bot,
      credentialStore,
      stateStorePath,
      seam,
      owed,
      acked,
      starts,
      calls,
      sentProblems,
      clock,
      hold,
      makeHost: host,
      holdNextRead: () => {
        readHold.horizon = [...owed]
      },
      readHeld: () => readHold.release !== null,
      releaseRead: () => {
        const release = readHold.release
        readHold.release = null
        release?.()
      },
      emitTurnEnded: () => {
        const event = {
          kind: 'turn-ended' as const,
          conversation: { source: 'weixin' as const, externalId: 'weixin:ilink-1:wxid_owner' },
          worktreeId: 'ws-scout',
          paneKey: 'chat:pane-1',
          turnId: 1,
          stopReason: 'success' as const,
          at: clock.now,
          origin: 'delivery' as const
        }
        for (const listener of watched) {
          listener(event)
        }
      }
    }
  }

  const waitFor = (check: () => boolean | Promise<boolean>): Promise<void> =>
    vi.waitFor(
      async () => {
        if (!(await check())) {
          throw new Error('host did not reach that state')
        }
      },
      // The poller's own backoff between a failed batch and its retry is a second.
      { timeout: 8_000 }
    )

  it('wakes the bot once for an owner DM, answers in place, and never replays after a restart', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      expect(h.starts[0]!.externalId).toBe('weixin:ilink-1:wxid_owner')
      expect(h.starts[0]!.deliveryId).toBe('wx:ilink-1:m:501')
      await waitFor(() =>
        h.fake.recordedCalls().some((call) => call.path.endsWith('getupdates') && call.body)
      )
      // The answer goes back into the same conversation context.
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:501'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-1',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:501'),
          outcome: 'answered',
          prose: 'It is green.',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      await waitFor(() => h.acked.length === 1)
      const [sent] = h.fake.sentMessages()
      expect(sent).toMatchObject({
        toUserId: 'wxid_owner',
        text: 'It is green.',
        contextToken: 'ctx-1'
      })
      expect(sent?.clientId).toMatch(/^orca-/)
    } finally {
      host.stop()
    }

    // Same machine, new process: the cursor is kept and the replayed batch is not handled twice.
    h.fake.queueUpdates([ownerMessage()], 'cursor-1')
    const restarted = h.makeHost()
    try {
      await restarted.start()
      await waitFor(() => h.fake.cursorsReceived().some((cursor) => cursor === 'cursor-1'))
      // ast-grep-ignore: test-no-real-time-wait -- proving a replayed batch woke nothing needs a quiet window
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(h.starts).toHaveLength(1)
    } finally {
      restarted.stop()
    }
  })

  it('posts an answer whose row fills while the turn-ended drain is still reading the outbox', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)

      // The turn ends before its row is filled: its drain reads the outbox as it stands now.
      h.holdNextRead()
      h.emitTurnEnded()
      await waitFor(() => h.readHeld())

      // The fill lands during that read, and its wake must not be lost to the run already going.
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:501'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-1',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:501'),
          outcome: 'answered',
          prose: 'It is green.',
          filledAt: NOW
        }
      })
      notifyConnectorRepliesFilled({ weixin: { service: host } })
      h.releaseRead()

      await waitFor(() => h.acked.length === 1)
      expect(h.fake.sentMessages()).toMatchObject([
        { toUserId: 'wxid_owner', text: 'It is green.', contextToken: 'ctx-1' }
      ])
    } finally {
      host.stop()
    }
  })

  it('retries a batch whose handling failed, then wakes the bot exactly once', async () => {
    const h = await harness({ startShouldThrow: [true] })
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      expect(h.starts).toHaveLength(1)
      const polls = h.fake.cursorsReceived().filter((cursor) => cursor === '')
      expect(polls.length).toBeGreaterThanOrEqual(2)
    } finally {
      host.stop()
    }
  })

  it('keeps an unconfirmed sender from waking the bot and waits for a local confirmation', async () => {
    const h = await harness({ ownerUserId: '' })
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => host.listStatuses()[0]?.pendingOwnerUserId === 'wxid_owner')
      // ast-grep-ignore: test-no-real-time-wait -- proving an unconfirmed sender never wakes the bot
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(h.starts).toEqual([])
      const confirmed = await host.confirmOwner('ilink-1', 'wxid_owner', 'Maya')
      expect(confirmed?.ownerUserId).toBe('wxid_owner')
      expect(host.listStatuses()[0]?.pendingOwnerUserId).toBeUndefined()
    } finally {
      host.stop()
    }
  })

  it('drops the conversation and its queued answer when the account is disconnected', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      await host.detachAccount('ilink-1')
      expect(host.listStatuses()).toEqual([])
      const store = new WeixinStateStore(h.stateStorePath)
      await store.load()
      expect(store.getCursor('ilink-1')).toBe('')
      expect(store.getReplyBinding('ilink-1', 'm:501')).toBeNull()
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:501'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-1',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:501'),
          outcome: 'answered',
          prose: 'stale',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      // ast-grep-ignore: test-no-real-time-wait -- proving a disconnect silences a queued answer
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(h.fake.sentMessages()).toEqual([])
    } finally {
      host.stop()
    }
  })

  it('reports the re-scan states and refuses a scan while the connector is off', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      await host.start()
      const off = new WeixinHostService({
        userDataPath: h.dir,
        getBots: () => [h.bot],
        seam: () => h.seam,
        host: dummyHost,
        isEnabled: () => false,
        apiBaseUrl: h.baseUrl,
        allowLoopbackBase: true
      })
      const refused = await off.startLogin('bot-scout')
      expect(refused).toEqual({ state: 'failed', reason: 'weixin_off' })

      h.fake.queueQrStatus({ status: 'scaned' })
      const started = await host.startLogin('bot-scout')
      expect(started.state).toBe('waiting')
      expect(started.qrContent).toContain('liteapp.weixin.qq.com')
      await waitFor(() => host.loginStatus().state === 'scanned')
      host.cancelLogin()
      expect(host.loginStatus().state).toBe('cancelled')
    } finally {
      host.stop()
    }
  })

  it("keeps a repeated sign-in's owner and dedupe progress but retires its old reply contexts", async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      await waitFor(() => h.fake.cursorsReceived().includes('cursor-1'))
      const before = new WeixinStateStore(h.stateStorePath)
      await before.load()
      expect(before.getReplyBinding('ilink-1', 'm:501')?.contextToken).toBe('ctx-1')

      // The same account scans again: a new sign-in for ilink-1 with a new token.
      h.fake.queueQrStatus({
        status: 'confirmed',
        bot_token: 'second-sign-in-token',
        ilink_bot_id: 'ilink-1',
        baseurl: 'https://ilinkai.weixin.qq.com',
        ilink_user_id: 'wxid_scan_hint'
      })
      await host.startLogin('bot-scout')
      await waitFor(() => host.loginStatus().state === 'confirmed')
      await waitFor(() =>
        h.credentialStore
          .getAccount('ilink-1')
          .then((credential) => credential?.botToken === 'second-sign-in-token')
      )

      const after = new WeixinStateStore(h.stateStorePath)
      await after.load()
      // Owner and the dedupe cursor survive the re-scan; no context from before it does.
      expect(host.listStatuses()[0]?.ownerUserId).toBe('wxid_owner')
      expect(after.getCursor('ilink-1')).toBe('cursor-1')
      expect(await after.claimMessage('ilink-1', 'm:501', NOW)).toBe(false)
      expect(after.getReplyBinding('ilink-1', 'm:501')).toBeNull()

      // The answer owed to a pre-scan message is not posted on the new sign-in.
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:501'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-1',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:501'),
          outcome: 'answered',
          prose: 'pre-scan answer',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      await waitFor(() => h.acked.length === 1)
      expect(h.fake.sentMessages()).toEqual([])
      expect(host.listStatuses()[0]?.lastError).toBe('reply_context_missing')
    } finally {
      host.stop()
    }
  })

  it('waits out a server pause instead of retrying around it, and restarts a reconnecting account', async () => {
    const paused = await harness()
    const pausedHost = paused.makeHost()
    try {
      const store = new WeixinStateStore(paused.stateStorePath, { persistDebounceMs: 0 })
      await store.load()
      await store.markSessionPaused('ilink-1', NOW + 60 * 60 * 1000)
      await store.flush()
      await pausedHost.start()
      await waitFor(() => pausedHost.listStatuses()[0]?.pollState === 'session_paused')
      expect(pausedHost.listStatuses()[0]?.sessionPausedUntil).toBe(NOW + 60 * 60 * 1000)
      const polls = paused.fake.cursorsReceived().length
      expect(await pausedHost.retryPoller('ilink-1')).toBe('session_paused')
      // ast-grep-ignore: test-no-real-time-wait -- proving a refused retry starts no poll needs a quiet window
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(paused.fake.cursorsReceived().length).toBe(polls)
    } finally {
      pausedHost.stop()
    }

    const reconnecting = await harness()
    const host = reconnecting.makeHost()
    try {
      await host.start()
      await waitFor(() => host.listStatuses()[0]?.pollState === 'connected')
      reconnecting.fake.failNext('getupdates', { kind: 'http', status: 503 })
      reconnecting.fake.failNext('getupdates', { kind: 'http', status: 503 })
      await waitFor(() => host.listStatuses()[0]?.pollState === 'reconnecting')
      const polls = reconnecting.fake.cursorsReceived().length
      expect(await host.retryPoller('ilink-1')).toBe('restarted')
      await waitFor(() => host.listStatuses()[0]?.pollState === 'connected')
      expect(reconnecting.fake.cursorsReceived().length).toBeGreaterThan(polls)
    } finally {
      host.stop()
    }
  })

  it('clears a stale reply problem once a later answer is delivered', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      // An answer for a message that was never seen: nothing is sent and the card says why.
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:900'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-900',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:900'),
          outcome: 'answered',
          prose: 'orphan',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      await waitFor(() => host.listStatuses()[0]?.lastError === 'reply_context_missing')

      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:501'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-501',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:501'),
          outcome: 'answered',
          prose: 'delivered answer',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      await waitFor(() => h.fake.sentMessages().length === 1)
      await waitFor(() => host.listStatuses()[0]?.lastError === undefined)
    } finally {
      host.stop()
    }
  })

  it('drains a late fill without another message, and never posts the same answer twice', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      // The turn ended before its answer was filled: no more inbound messages arrive.
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:501'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-501',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:501'),
          outcome: 'answered',
          prose: 'late answer',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      host.repliesFilled()
      await waitFor(() => h.acked.length === 1)
      // ast-grep-ignore: test-no-real-time-wait -- proving the second wake posts nothing needs a quiet window
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(h.fake.sentMessages().map((message) => message.text)).toEqual(['late answer'])
      expect(h.acked).toEqual([weixinDeliveryId('ilink-1', 'm:501')])
    } finally {
      host.stop()
    }
  })

  it("finishes the old sign-in's in-flight batch before retiring its contexts", async () => {
    const held = weixinDeliveryId('ilink-1', 'm:701')
    const h = await harness({ holdDelivery: held })
    const host = h.makeHost()
    try {
      h.fake.queueUpdates(
        [
          ownerMessage({ message_id: 701, context_token: 'ctx-pre-A' }),
          ownerMessage({ message_id: 702, context_token: 'ctx-pre-B' })
        ],
        'cursor-1'
      )
      await host.start()
      // The first message of the batch is inside its dispatch when the account signs in again.
      await waitFor(() => h.hold.waiters.length > 0)
      h.fake.queueQrStatus({
        status: 'confirmed',
        bot_token: 'second-sign-in-token',
        ilink_bot_id: 'ilink-1',
        baseurl: 'https://ilinkai.weixin.qq.com',
        ilink_user_id: 'wxid_scan_hint'
      })
      await host.startLogin('bot-scout')
      await waitFor(() => host.loginStatus().state === 'confirmed')
      h.hold.release()
      // Once the re-scan settles, nothing from before it may answer a later message.
      await waitFor(async () => {
        const store = new WeixinStateStore(h.stateStorePath)
        await store.load()
        return (
          store.getCursor('ilink-1') !== '' || store.getReplyBinding('ilink-1', 'm:702') === null
        )
      })
      // ast-grep-ignore: test-no-real-time-wait -- the old batch settles asynchronously after the gate opens
      await new Promise((resolve) => setTimeout(resolve, 120))
      const store = new WeixinStateStore(h.stateStorePath)
      await store.load()
      expect(store.getReplyBinding('ilink-1', 'm:701')).toBeNull()
      expect(store.getReplyBinding('ilink-1', 'm:702')).toBeNull()

      h.fake.queueUpdates([ownerMessage({ message_id: 703, context_token: 'ctx-new' })], 'cursor-2')
      await waitFor(() =>
        h.calls.some((call) => call.deliveryId === weixinDeliveryId('ilink-1', 'm:703'))
      )
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:703'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-703',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:703'),
          outcome: 'answered',
          prose: 'after the rescan',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      await waitFor(() => h.fake.sentMessages().length === 1)
      expect(h.fake.sentMessages()[0]?.contextToken).toBe('ctx-new')
    } finally {
      host.stop()
    }
  })

  it('keeps the same Orca chat after a context is retired instead of starting another', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.calls.length === 1)
      expect(h.calls[0]?.kind).toBe('start')

      // A refused sign-in retires the account's contexts, not the conversation.
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:501'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-501',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:501'),
          outcome: 'answered',
          prose: 'refused',
          filledAt: NOW
        }
      })
      h.fake.failNext('sendmessage', { kind: 'http', status: 401 })
      host.repliesFilled()
      await waitFor(() => h.acked.length === 1)

      h.fake.queueUpdates([ownerMessage({ message_id: 502, context_token: 'ctx-502' })], 'cursor-2')
      await waitFor(() => h.calls.length === 2)
      // Same person, same linked chat: the next message continues there rather than opening a thread.
      expect(h.calls[1]).toMatchObject({ kind: 'send' })
    } finally {
      host.stop()
    }
  })

  it('hides an expired pause and resumes on its own once the deadline passes', async () => {
    const h = await harness()
    const store = new WeixinStateStore(h.stateStorePath, { persistDebounceMs: 0 })
    await store.load()
    await store.markSessionPaused('ilink-1', NOW + 60_000)
    await store.flush()
    const host = h.makeHost()
    try {
      await host.start()
      await waitFor(() => host.listStatuses()[0]?.pollState === 'session_paused')
      expect(host.listStatuses()[0]?.sessionPausedUntil).toBe(NOW + 60_000)
      const before = h.fake.cursorsReceived().length
      h.clock.now = NOW + 61_000
      await waitFor(() => h.fake.cursorsReceived().length > before)
      await waitFor(() => host.listStatuses()[0]?.pollState === 'connected')
      expect(host.listStatuses()[0]?.sessionPausedUntil).toBeUndefined()
    } finally {
      host.stop()
    }
  })
})
