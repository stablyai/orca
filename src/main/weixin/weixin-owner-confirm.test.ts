// The first-run path end to end: scan, candidate, local confirmation, then the first private message.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import type { WeixinMessage } from './weixin-api-types'
import { weixinDeliveryId } from './weixin-addressing'
import { WeixinCredentialStore, type WeixinAccountCredential } from './weixin-credential-store'
import { WeixinHostService } from './weixin-host-service'
import { weixinReplyAccount } from './weixin-reply-drain'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000
const emptyConversationHost = (): ExternalConversationHost => ({})
const SCAN_TOKEN = 'scan-only-token-0123456789'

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

function directMessage(patch: Partial<WeixinMessage> = {}): WeixinMessage {
  return {
    message_id: 601,
    from_user_id: 'wxid_owner',
    message_type: 1,
    context_token: 'ctx-601',
    item_list: [{ type: 1, text_item: { text: 'first private message' } }],
    ...patch
  }
}

type Harness = {
  fake: FakeWeixinServer
  bot: Bot
  host: WeixinHostService
  credentialStore: WeixinCredentialStore
  stateStorePath: string
  calls: { kind: 'start' | 'send'; externalId: string; deliveryId: string }[]
  owed: JournalConnectorReplyRow[]
  acked: string[]
  sentProblems: string[]
}

describe('Weixin first-run owner confirmation', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  async function harness(options?: {
    credentialStore?: WeixinCredentialStore
    credential?: WeixinAccountCredential
  }): Promise<Harness> {
    const fake = new FakeWeixinServer()
    const baseUrl = await fake.start()
    cleanups.push(() => fake.close())
    const dir = mkdtempSync(join(tmpdir(), 'weixin-confirm-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const credentialStore =
      options?.credentialStore ?? new WeixinCredentialStore(join(dir, 'accounts.enc'))
    const stateStorePath = join(dir, 'state.json')
    if (options?.credential) {
      await credentialStore.saveAccount(options.credential)
    }
    const owed: JournalConnectorReplyRow[] = []
    const acked: string[] = []
    const calls: Harness['calls'] = []
    const sentProblems: string[] = []
    const linked = new Set<string>()
    const knownDeliveries = new Set<string>()
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [...owed],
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
    const seamStub = {
      receipts: {
        known: (_key: unknown, deliveryId: string) => knownDeliveries.has(deliveryId)
      },
      watch: () => () => undefined,
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: 's-1', worktreeId: 'ws-scout' } : null,
      send: async (_h: unknown, key: { externalId: string }, deliveryId: string) => {
        calls.push({ kind: 'send', externalId: key.externalId, deliveryId })
        knownDeliveries.add(deliveryId)
        return { outcome: 'accepted' as const }
      },
      start: async (_h: unknown, key: { externalId: string }, deliveryId: string) => {
        linked.add(key.externalId)
        calls.push({ kind: 'start', externalId: key.externalId, deliveryId })
        knownDeliveries.add(deliveryId)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members the bridge calls are faked
    const seam = seamStub as unknown as ExternalConversationSeam
    const bot = makeBot()
    const host = new WeixinHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam,
      host: emptyConversationHost,
      replyJournal: () => journal,
      credentialStore,
      stateStore: new WeixinStateStore(stateStorePath, { persistDebounceMs: 0 }),
      apiBaseUrl: baseUrl,
      allowLoopbackBase: true,
      now: () => NOW,
      updateBot: async (id, updater) => {
        if (id === bot.id) {
          Object.assign(bot, updater(bot))
        }
      }
    })
    return {
      fake,
      bot,
      host,
      credentialStore,
      stateStorePath,
      calls,
      owed,
      acked,
      sentProblems
    }
  }

  const waitFor = (check: () => boolean | Promise<boolean>): Promise<void> =>
    vi.waitFor(
      async () => {
        if (!(await check())) {
          throw new Error('host did not reach that state')
        }
      },
      { timeout: 8_000 }
    )

  async function scanAndConfirmLogin(h: Harness): Promise<void> {
    h.fake.queueQrStatus({ status: 'scaned' })
    h.fake.queueQrStatus({
      status: 'confirmed',
      bot_token: SCAN_TOKEN,
      ilink_bot_id: 'ilink-1',
      baseurl: 'https://ilinkai.weixin.qq.com',
      ilink_user_id: 'wxid_scan_hint'
    })
    await h.host.start()
    const started = await h.host.startLogin('bot-scout')
    expect(started.state).toBe('waiting')
    await waitFor(() => h.host.loginStatus().state === 'confirmed')
    await waitFor(() => h.host.listStatuses().length === 1)
  }

  it('wakes the confirmed owner in the same process, without a restart or another scan', async () => {
    const h = await harness()
    try {
      await scanAndConfirmLogin(h)
      // Nothing prefilled: the scanned account is known, but no one is the owner yet.
      expect(h.host.listStatuses()[0]?.ownerUserId).toBeUndefined()

      h.fake.queueUpdates([directMessage()], 'cursor-1')
      await waitFor(() => h.host.listStatuses()[0]?.pendingOwnerUserId === 'wxid_owner')
      expect(h.calls).toEqual([])
      expect(h.host.listStatuses()[0]?.ownerUserId).toBeUndefined()

      const confirmed = await h.host.confirmOwner('ilink-1', 'wxid_owner', 'Maya')
      expect(confirmed?.ownerUserId).toBe('wxid_owner')
      // The card must already agree with what the router will read on the very next message.
      expect(h.host.listStatuses()[0]?.ownerUserId).toBe('wxid_owner')
      expect(h.host.listStatuses()[0]?.pendingOwnerUserId).toBeUndefined()

      h.fake.queueUpdates(
        [directMessage({ message_id: 602, context_token: 'ctx-602' })],
        'cursor-2'
      )
      await waitFor(() => h.calls.length === 1)
      expect(h.calls[0]).toEqual({
        kind: 'start',
        externalId: 'weixin:ilink-1:wxid_owner',
        deliveryId: weixinDeliveryId('ilink-1', 'm:602')
      })

      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: weixinDeliveryId('ilink-1', 'm:602'),
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-602',
        queued: false,
        fill: {
          answerDeliveryId: weixinDeliveryId('ilink-1', 'm:602'),
          outcome: 'answered',
          prose: 'Answer to the first message',
          filledAt: NOW
        }
      })
      h.host.repliesFilled()
      await waitFor(() => h.acked.length === 1)
      expect(h.fake.sentMessages().map((sent) => [sent.text, sent.contextToken])).toEqual([
        ['Answer to the first message', 'ctx-602']
      ])
      // One wake, one answer: no replay, no second scan.
      expect(h.calls).toHaveLength(1)
    } finally {
      h.host.stop()
    }
  })

  it('refuses a confirmation once the account is gone, and never brings it back', async () => {
    const h = await harness()
    try {
      await scanAndConfirmLogin(h)
      await h.host.detachAccount('ilink-1')
      expect(h.host.listStatuses()).toEqual([])
      expect(await h.host.confirmOwner('ilink-1', 'wxid_owner', 'Maya')).toBeNull()
      expect(h.host.listStatuses()).toEqual([])
    } finally {
      h.host.stop()
    }
  })

  it('leaves the owner unconfirmed when the write fails, and says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weixin-confirm-fail-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const real = new WeixinCredentialStore(join(dir, 'accounts.enc'))
    // A store whose confirmation write fails, to check the owner is not claimed in the host either.
    const failing: WeixinCredentialStore = Object.assign(Object.create(real), {
      updateAccount: async () => null
    })
    const h = await harness({ credentialStore: failing })
    try {
      await scanAndConfirmLogin(h)
      h.fake.queueUpdates([directMessage()], 'cursor-1')
      await waitFor(() => h.host.listStatuses()[0]?.pendingOwnerUserId === 'wxid_owner')
      expect(await h.host.confirmOwner('ilink-1', 'wxid_owner', 'Maya')).toBeNull()
      expect(h.host.listStatuses()[0]?.ownerUserId).toBeUndefined()
      expect(h.host.listStatuses()[0]?.pendingOwnerUserId).toBe('wxid_owner')
      expect(h.calls).toEqual([])
    } finally {
      h.host.stop()
    }
  })

  it('wakes nobody for another sender or a group, before and after confirming', async () => {
    const h = await harness()
    try {
      await scanAndConfirmLogin(h)
      // Before confirmation: a stranger and a group message change nothing.
      h.fake.queueUpdates(
        [
          directMessage({ message_id: 611, from_user_id: 'wxid_other', context_token: 'ctx-611' }),
          directMessage({ message_id: 612, group_id: 'group-1', context_token: 'ctx-612' })
        ],
        'cursor-1'
      )
      // The first unconfirmed sender is only a candidate; the group message is refused outright.
      await waitFor(() => h.host.listStatuses()[0]?.pendingOwnerUserId === 'wxid_other')
      expect(h.calls).toEqual([])

      await h.host.confirmOwner('ilink-1', 'wxid_owner', 'Maya')
      h.fake.queueUpdates(
        [
          directMessage({ message_id: 613, from_user_id: 'wxid_other', context_token: 'ctx-613' }),
          directMessage({ message_id: 614, group_id: 'group-1', context_token: 'ctx-614' })
        ],
        'cursor-2'
      )
      // Give the batch a chance to run; neither may wake the bot.
      await waitFor(() => h.fake.cursorsReceived().includes('cursor-2'))
      expect(h.calls).toEqual([])
    } finally {
      h.host.stop()
    }
  })
})
