import Database from '../sqlite/sync-database'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { eligibleProfiles, readFeishuMessage } from './feishu-cli'
import { dmKey } from './feishu-binding'
import { FeishuInbox } from './feishu-inbox'
import {
  readFeishuGroupMessage,
  readFeishuGroupRefusal,
  type FeishuGroupMessage
} from './feishu-message'
import { cloudConversation } from '../../shared/connectors/connector-cloud-contract'
import {
  FEISHU_MAX_PENDING_MESSAGES,
  FEISHU_MAX_REFUSALS_PER_ACCOUNT,
  FEISHU_RECORD_MAX_AGE_MS,
  FEISHU_REVIEW_RETENTION_MS,
  FEISHU_SETTLED_RETENTION_MS
} from './feishu-resource-limits'

const profile = { name: 'example', appId: 'cli_example', brand: 'feishu' }
const event = {
  type: 'im.message.receive_v1',
  chat_type: 'p2p',
  message_type: 'text',
  create_time: '1800000000000',
  event_id: 'event-one',
  message_id: 'om_first',
  chat_id: 'oc_one',
  sender_id: 'ou_one',
  content: 'Hello'
} as const

it('drops unsupported streams and rejects an alias that shadows a pinned app', () => {
  expect(readFeishuMessage(JSON.stringify(event))).toEqual(event)
  expect(
    readFeishuMessage(JSON.stringify({ ...event, content: '\u001b[31mHello\u001b[0m\u0007\u202e' }))
      ?.content
  ).toBe('Hello')
  expect(readFeishuMessage(JSON.stringify({ ...event, chat_type: 'group' }))).toBeNull()
  expect(readFeishuMessage(JSON.stringify({ ...event, message_type: 'post' }))).toBeNull()
  expect(readFeishuMessage(JSON.stringify({ ...event, sender_id: '' }))).toBeNull()
  expect(
    eligibleProfiles([profile, { ...profile, name: 'cli_example', appId: 'cli_other' }])
  ).not.toContainEqual(profile)
})

it('accepts only a human in the configured group explicitly mentioning this SDK bot', () => {
  const policy = { chatIds: ['oc_group'], senders: ['ou_member'] }
  const input = {
    app_id: 'cli_example',
    event_id: 'ev_group',
    tenant_key: 'tenant',
    sender: {
      sender_type: 'user',
      sender_id: { open_id: 'ou_member' },
      tenant_key: 'tenant'
    },
    message: {
      chat_type: 'topic_group',
      chat_id: 'oc_group',
      message_id: 'om_follow_up',
      root_id: 'om_root',
      message_type: 'text',
      create_time: '1800000000001',
      mentions: [
        { key: '@_user_1', id: { open_id: 'ou_bot' } },
        { key: '@_user_10', id: { open_id: 'ou_another' } }
      ],
      content: '{"text":"@_user_1 Compare @_user_10"}'
    }
  }
  const read = (value: unknown) => readFeishuGroupMessage(value, 'cli_example', 'ou_bot', policy)
  expect(read(input)).toMatchObject({
    message_id: 'om_follow_up',
    content: 'Compare @_user_10',
    group: {
      chatId: 'oc_group',
      tenant: 'tenant',
      rootId: 'om_root',
      inThread: true,
      sender: 'ou_member'
    }
  })
  for (const rejected of [
    { ...input, app_id: 'cli_other' },
    { ...input, sender: { ...input.sender, sender_type: 'app' } },
    { ...input, sender: { ...input.sender, tenant_key: 'outside' } },
    { ...input, sender: { ...input.sender, sender_id: { open_id: 'ou_other' } } },
    { ...input, message: { ...input.message, chat_id: 'oc_other' } },
    { ...input, message: { ...input.message, message_type: 'post' } },
    { ...input, message: { ...input.message, mentions: input.message.mentions.slice(1) } }
  ]) {
    expect(read(rejected)).toBeNull()
  }
  expect(
    readFeishuGroupMessage(input, 'cli_example', 'ou_bot', { chatIds: ['oc_group'], senders: [] })
  ).toBeNull()
})

it('offers a shared app once under the profile the CLI actually resolves for its ID', () => {
  const alias = { ...profile, name: 'second-name' }
  expect(eligibleProfiles([profile, alias])).toEqual([profile])
  expect(eligibleProfiles([alias, profile])).toEqual([alias])
  expect(eligibleProfiles([profile, { ...alias, name: profile.appId }])).not.toContainEqual(profile)
  expect(eligibleProfiles([profile, { ...alias, name: profile.name }])).toEqual([])
})

it('keeps a pending group delivery out of the inbox read by a DM-only build', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-group-downgrade-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const b = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', b, event)).toBe(true)
    const [paired] = inbox.bindings('scope')
    inbox.accept(paired, {
      ...event,
      chat_type: 'group',
      chat_id: 'oc_group',
      sender_id: 'ou_member',
      message_id: 'om_group',
      event_id: 'e_group',
      create_time: '1800000000001',
      group: {
        chatId: 'oc_group',
        tenant: 'tenant',
        rootId: 'om_group',
        inThread: false,
        sender: 'ou_member'
      }
    })
    inbox.accept(paired, {
      ...event,
      message_id: 'om_dm',
      event_id: 'e_dm',
      create_time: '1800000000002'
    })
    expect(inbox.next(b.account)?.mid).toBe('om_group')
    const oldReader = new Database(file)
    try {
      const legacyRead = oldReader
        .prepare(
          'SELECT mid FROM inbox WHERE account=? AND body IS NOT NULL AND review=0 ORDER BY rowid LIMIT 1'
        )
        .get(b.account)
      expect(legacyRead).toEqual({ mid: 'om_dm' })
    } finally {
      oldReader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps the pairing, actor, original DM and both replay keys bound across a restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-inbox-'))
  const path = join(dir, 'inbox.sqlite')
  let inbox = new FeishuInbox(path)
  const other = new FeishuInbox(path)
  try {
    const b = inbox.add('first', 'bot', profile)
    expect(other.bindings('second')).toEqual([])
    expect(() => other.add('second', 'another', profile)).toThrow()
    expect(inbox.pair('first', b, event)).toBe(true)
    inbox.close()
    inbox = new FeishuInbox(path)
    const [bound] = inbox.bindings('first')
    expect(cloudConversation(dmKey(bound))).toBeNull()
    const next = { ...event, create_time: '1800000000100', message_id: 'om_next', event_id: 'next' }
    for (const denied of [
      event,
      { ...next, sender_id: 'ou_other' },
      { ...next, chat_id: 'oc_other' },
      { ...next, create_time: '1799999999999' }
    ]) {
      inbox.accept(bound, denied)
    }
    expect(inbox.next(b.account)).toBeUndefined()
    inbox.accept(bound, next)
    inbox.admitted(b.account, next.message_id)
    inbox.accept(bound, { ...next, message_id: 'om_another' })
    inbox.accept(bound, { ...next, event_id: 'other' })
    expect(inbox.next(b.account)).toBeUndefined()
    expect(inbox.postWindowStart(b.account, 'om_next', 1000)).toBe(1000)
    expect(inbox.postWindowStart(b.account, 'om_next', 1000 + 55 * 60_000)).toBe(1000)
    expect(inbox.postWindowStart(b.account, 'om_unknown', 1000)).toBeNull()
    other.remove('second', 'bot', b.account)
    expect(inbox.bindings('first')).toHaveLength(1)
    inbox.remove('first', 'bot', b.account)
    const replacement = inbox.add('first', 'bot', profile)
    inbox.remove('first', 'bot', b.account)
    expect(inbox.bindings('first')).toEqual([replacement])
  } finally {
    inbox.close()
    other.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('opens a legacy paired CLI grant without changing its identity and reserves both transports in the same database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-upgrade-'))
  const file = join(dir, 'inbox.sqlite')
  try {
    const old = new Database(file)
    old.exec(`CREATE TABLE bindings(account TEXT PRIMARY KEY, scope TEXT NOT NULL, bot TEXT NOT NULL, profile TEXT NOT NULL, app TEXT NOT NULL UNIQUE, owner TEXT, chat TEXT, pairedAt INTEGER, UNIQUE(scope,bot));
      INSERT INTO bindings VALUES('old-account','scope','old-bot','old-profile','cli_old','ou_one','oc_one',42)`)
    old.close()
    const store = new FeishuInbox(file)
    try {
      const oldGrant = {
        account: 'old-account',
        bot: 'old-bot',
        profile: 'old-profile',
        app: 'cli_old',
        owner: 'ou_one',
        chat: 'oc_one',
        pairedAt: 42,
        dmAllowlist: []
      }
      expect(store.bindings('scope')).toEqual([oldGrant])
      expect(store.credential(oldGrant.account)).toBeNull()
      expect(() =>
        store.add('scope', 'other', { appId: 'cli_old', sealedSecret: 'encrypted' })
      ).toThrow()
      expect(() =>
        store.add('scope', 'old-bot', { appId: 'cli_new', sealedSecret: 'encrypted' })
      ).toThrow()
      const sdk = store.add('scope', 'new-bot', { appId: 'cli_new', sealedSecret: 'encrypted' })
      expect(sdk.profile).toBeNull()
      expect(store.credential(sdk.account)).toBe('encrypted')
      expect(() => store.add('another', 'another', { ...profile, appId: 'cli_new' })).toThrow()
      expect(new Set(store.bindings('scope'))).toEqual(new Set([oldGrant, sdk]))
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('reads legacy and partial saved group policies without trusting anyone unlisted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-saved-group-policies-'))
  const file = join(dir, 'inbox.sqlite')
  try {
    const old = new Database(file)
    old.exec(`CREATE TABLE bindings(account TEXT PRIMARY KEY, scope TEXT NOT NULL, bot TEXT NOT NULL, profile TEXT NOT NULL, app TEXT NOT NULL UNIQUE, owner TEXT, chat TEXT, pairedAt INTEGER, group_policy TEXT, UNIQUE(scope,bot));
      INSERT INTO bindings VALUES
        ('account','scope','bot-legacy','cli_example','cli_example','ou_owner','oc_owner',1,'{"chatId":"oc_group","members":["ou_member"]}'),
        ('account-2','scope','bot-partial','cli_example_2','cli_example_2','ou_owner','oc_owner',1,'{"chatIds":["oc_group"]}')`)
    old.close()
    const store = new FeishuInbox(file)
    try {
      const byBot = new Map(store.bindings('scope').map((binding) => [binding.bot, binding]))
      expect(byBot.get('bot-legacy')?.group).toEqual({
        chatIds: ['oc_group'],
        senders: ['ou_member']
      })
      expect(byBot.get('bot-partial')?.group).toEqual({
        chatIds: ['oc_group'],
        senders: []
      })
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('admits allowlisted DMs, rejects strangers and throttles the refusal record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-dm-allowlist-'))
  const inbox = new FeishuInbox(join(dir, 'inbox.sqlite'))
  try {
    const b = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      dmAllowlist: ['ou_friend', 'ou_second']
    })
    expect(inbox.pair('scope', b, event)).toBe(true)
    const [paired] = inbox.bindings('scope')
    const accepted = (sender: string, chat: string, mid: string) =>
      inbox.accept(paired, {
        ...event,
        sender_id: sender,
        chat_id: chat,
        message_id: mid,
        event_id: `e_${mid}`,
        create_time: '1800000000001'
      })
    expect(accepted('ou_one', 'oc_one', 'om_owner')).toBe(true)
    expect(accepted('ou_friend', 'oc_friend', 'om_friend')).toBe(true)
    expect(accepted('ou_second', 'oc_second', 'om_second')).toBe(true)
    expect(accepted('ou_stranger', 'oc_stranger', 'om_stranger')).toBe(false)
    const owner = inbox.dmRoute(b.account, 'om_owner')
    const friend = inbox.dmRoute(b.account, 'om_friend')
    expect(owner).toBeDefined()
    expect(friend).toBeDefined()
    expect(dmKey(paired, owner)).not.toEqual(dmKey(paired, friend))
    expect(dmKey(paired, owner)).toEqual(dmKey(paired))
    expect(inbox.lastRefused(b.account)).toBeNull()
    expect(inbox.recordRefusal(b.account, { kind: 'dm', id: 'ou_stranger', at: 1_000 })).toBe(true)
    expect(inbox.lastRefused(b.account)).toEqual({ kind: 'dm', id: 'ou_stranger', at: 1_000 })
    expect(inbox.recordRefusal(b.account, { kind: 'dm', id: 'ou_stranger', at: 60_999 })).toBe(
      false
    )
    expect(inbox.recordRefusal(b.account, { kind: 'dm', id: 'ou_stranger', at: 61_000 })).toBe(true)
    expect(inbox.recordRefusal(b.account, { kind: 'dm', id: 'ou_other', at: 61_001 })).toBe(true)
    expect(inbox.recordRefusal(b.account, { kind: 'dm', id: 'ou_stranger', at: 61_002 })).toBe(
      false
    )
    expect(inbox.lastRefused(b.account)).toEqual({ kind: 'dm', id: 'ou_other', at: 61_001 })
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('treats an old queued DM without a route as the paired owner’s DM', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-legacy-dm-'))
  const file = join(dir, 'inbox.sqlite')
  try {
    const inbox = new FeishuInbox(file)
    const b = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    expect(inbox.pair('scope', b, event)).toBe(true)
    const [paired] = inbox.bindings('scope')
    expect(
      inbox.accept(paired, {
        ...event,
        create_time: '1800000000001',
        message_id: 'om_legacy',
        event_id: 'e_legacy'
      })
    ).toBe(true)
    inbox.close()

    const raw = new Database(file)
    raw.prepare("UPDATE inbox SET dm_route=NULL WHERE mid='om_legacy'").run()
    raw.close()

    const reopened = new FeishuInbox(file)
    try {
      expect(reopened.next(b.account)?.dm).toBeUndefined()
      expect(reopened.claimLegacyDm(b.account, 'om_legacy', 'oc_one', 'ou_one')).toEqual({
        chatId: 'oc_one',
        sender: 'ou_one'
      })
      expect(reopened.next(b.account)?.dm).toEqual({ chatId: 'oc_one', sender: 'ou_one' })
    } finally {
      reopened.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('requires a listed group and a trusted sender for every group message', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-group-policy-'))
  const inbox = new FeishuInbox(join(dir, 'inbox.sqlite'))
  try {
    const b = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: [] }
    })
    expect(inbox.pair('scope', b, event)).toBe(true)
    const [initial] = inbox.bindings('scope')
    const group = (chat: string, sender: string, mid: string): FeishuGroupMessage => ({
      ...event,
      chat_type: 'group',
      chat_id: chat,
      sender_id: sender,
      message_id: mid,
      event_id: `e_${mid}`,
      create_time: '1800000000001',
      group: { chatId: chat, tenant: 'tenant', rootId: mid, inThread: false, sender }
    })
    expect(inbox.accept(initial, group('oc_group', 'ou_anyone', 'om_member'))).toBe(false)
    expect(inbox.accept(initial, group('oc_unlisted', 'ou_anyone', 'om_unlisted'))).toBe(false)
    await inbox.updateRules(b.account, [], { chatIds: ['oc_group'], senders: ['ou_member'] })
    const [restricted] = inbox.bindings('scope')
    expect(inbox.accept(restricted, group('oc_group', 'ou_member', 'om_allowed'))).toBe(true)
    expect(inbox.accept(restricted, group('oc_group', 'ou_outsider', 'om_outsider'))).toBe(false)
    await inbox.updateRules(b.account, [], { chatIds: ['oc_group'], senders: [] })
    const [cleared] = inbox.bindings('scope')
    expect(inbox.accept(cleared, group('oc_group', 'ou_member', 'om_after_clear'))).toBe(false)
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('expires idle group topics, refreshes active ones, and releases a reservation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-group-topic-age-'))
  const inbox = new FeishuInbox(join(dir, 'inbox.sqlite'))
  try {
    const b = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    const now = 1_800_000_000_000
    for (let index = 0; index < 20; index += 1) {
      expect(inbox.claimGroupTopic(b.account, `topic-${index}`, now)).toBe(true)
    }
    expect(inbox.claimGroupTopic(b.account, 'topic-full', now)).toBe(false)
    expect(inbox.claimGroupTopic(b.account, 'topic-0', now + 6 * 24 * 60 * 60_000)).toBe(true)
    inbox.cleanup(now + 8 * 24 * 60 * 60_000)
    for (let index = 20; index < 39; index += 1) {
      expect(inbox.claimGroupTopic(b.account, `topic-${index}`, now + 8 * 24 * 60 * 60_000)).toBe(
        true
      )
    }
    expect(inbox.claimGroupTopic(b.account, 'topic-39', now + 8 * 24 * 60 * 60_000)).toBe(false)
    inbox.releaseGroupTopic(b.account, 'topic-0')
    expect(inbox.claimGroupTopic(b.account, 'topic-39', now + 8 * 24 * 60 * 60_000)).toBe(true)
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('expires refused sources after seven days and caps each account at the newest 200', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-refusal-age-'))
  const file = join(dir, 'inbox.sqlite')
  const now = 1_800_000_000_000
  try {
    const inbox = new FeishuInbox(file)
    const b = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    expect(
      inbox.recordRefusal(b.account, {
        kind: 'dm',
        id: 'ou_old',
        at: now - FEISHU_RECORD_MAX_AGE_MS - 1
      })
    ).toBe(true)
    inbox.cleanup(now)
    inbox.close()

    const afterExpiry = new Database(file)
    try {
      expect(afterExpiry.prepare("SELECT 1 FROM refusals WHERE id='ou_old'").get()).toBeUndefined()
    } finally {
      afterExpiry.close()
    }

    const reopened = new FeishuInbox(file)
    try {
      for (let index = 0; index < FEISHU_MAX_REFUSALS_PER_ACCOUNT + 5; index += 1) {
        expect(
          reopened.recordRefusal(b.account, { kind: 'dm', id: `ou_${index}`, at: now + index })
        ).toBe(true)
      }
    } finally {
      reopened.close()
    }
    const afterCap = new Database(file)
    try {
      const row = afterCap
        .prepare('SELECT COUNT(*) AS count,MIN(at) AS oldest FROM refusals WHERE account=?')
        .get(b.account)
      expect(row).toEqual({ count: FEISHU_MAX_REFUSALS_PER_ACCOUNT, oldest: now + 5 })
    } finally {
      afterCap.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('retains unfinished and review-pending inbox rows while expiring settled history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-inbox-retention-'))
  const file = join(dir, 'inbox.sqlite')
  const now = 1_800_000_000_000
  try {
    const inbox = new FeishuInbox(file)
    const b = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    expect(inbox.pair('scope', b, event)).toBe(true)
    const [paired] = inbox.bindings('scope')
    const message = (mid: string) => ({
      ...event,
      message_id: mid,
      event_id: `e_${mid}`,
      create_time: '1800000000001'
    })
    for (const mid of ['done-old', 'done-new', 'pending-old', 'review-old', 'review-recent']) {
      expect(inbox.accept(paired, message(mid))).toBe(true)
    }
    inbox.finishReply(b.account, 'done-old', false)
    inbox.finishReply(b.account, 'done-new', false)
    inbox.finishReply(b.account, 'review-old', true)
    inbox.finishReply(b.account, 'review-recent', true)
    inbox.close()

    const raw = new Database(file)
    try {
      raw
        .prepare(
          "UPDATE inbox SET created_at=? WHERE mid IN ('done-old','pending-old','review-recent')"
        )
        .run(now - 8 * 24 * 60 * 60_000)
      raw
        .prepare("UPDATE inbox SET created_at=? WHERE mid='review-old'")
        .run(now - FEISHU_REVIEW_RETENTION_MS - 1)
      raw
        .prepare("UPDATE inbox SET created_at=? WHERE mid='done-new'")
        .run(now - FEISHU_SETTLED_RETENTION_MS / 2)
    } finally {
      raw.close()
    }

    const reopened = new FeishuInbox(file)
    try {
      reopened.cleanup(now)
    } finally {
      reopened.close()
    }
    const after = new Database(file)
    try {
      expect(
        after
          .prepare(
            "SELECT mid FROM inbox WHERE mid IN ('done-old','done-new','pending-old','review-old','review-recent') ORDER BY mid"
          )
          .all()
          .map((row) => row.mid)
      ).toEqual(['done-new', 'pending-old', 'review-recent'])
    } finally {
      after.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('reports the refused group or group sender for an allowed mention', () => {
  const policy = { chatIds: ['oc_group'], senders: ['ou_member'] }
  const input = {
    app_id: 'cli_example',
    event_id: 'ev_group',
    tenant_key: 'tenant',
    sender: {
      sender_type: 'user',
      sender_id: { open_id: 'ou_member' },
      tenant_key: 'tenant'
    },
    message: {
      chat_type: 'group',
      chat_id: 'oc_group',
      message_id: 'om_mention',
      message_type: 'text',
      create_time: '1800000000001',
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }],
      content: '{"text":"@_user_1 hello"}'
    }
  }
  const read = (value: unknown) => readFeishuGroupRefusal(value, 'cli_example', 'ou_bot', policy)
  expect(read(input)).toBeNull()
  expect(read({ ...input, message: { ...input.message, chat_id: 'oc_other' } })).toEqual({
    refusal: { kind: 'group', id: 'oc_other' }
  })
  expect(
    read({ ...input, sender: { ...input.sender, sender_id: { open_id: 'ou_outsider' } } })
  ).toEqual({ refusal: { kind: 'group-sender', id: 'ou_outsider' } })
  expect(
    readFeishuGroupRefusal(input, 'cli_example', 'ou_bot', {
      chatIds: ['oc_group'],
      senders: []
    })
  ).toEqual({ refusal: { kind: 'group-sender', id: 'ou_member' } })
  expect(read({ ...input, message: { ...input.message, mentions: [] } })).toBeNull()
})

it('ignores a redelivered message without charging its sender or sending busy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-redelivery-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const b = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      dmAllowlist: ['ou_friend']
    })
    expect(inbox.pair('scope', b, event)).toBe(true)
    const [bound] = inbox.bindings('scope')
    const message = {
      ...event,
      sender_id: 'ou_friend',
      chat_id: 'oc_friend',
      message_id: 'om_redelivered',
      event_id: 'event-redelivered',
      create_time: '1800000000001'
    }
    const now = 1_800_000_001_000
    expect(inbox.admit(bound, message, now)).toBe('accepted')
    expect(inbox.admit(bound, message, now + 1)).toBe('ignored')
    expect(inbox.admit(bound, { ...message, event_id: 'event-other' }, now + 2)).toBe('ignored')
    expect(inbox.admit(bound, { ...message, message_id: 'om_other' }, now + 3)).toBe('ignored')

    const reader = new Database(file)
    try {
      expect(
        reader
          .prepare('SELECT count FROM sender_rates WHERE account=? AND sender=?')
          .get(bound.account, 'ou_friend')
      ).toEqual({ count: 1 })
      expect(reader.prepare('SELECT COUNT(*) AS count FROM busy_notices').get()?.count).toBe(0)
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('rejects a message at the pending limit without charging its sender', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-pending-limit-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const b = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      dmAllowlist: ['ou_friend']
    })
    expect(inbox.pair('scope', b, event)).toBe(true)
    const [bound] = inbox.bindings('scope')
    for (let index = 0; index < FEISHU_MAX_PENDING_MESSAGES; index += 1) {
      expect(
        inbox.accept(bound, {
          ...event,
          message_id: `om_fill_${index}`,
          event_id: `event-fill-${index}`,
          create_time: '1800000000001'
        })
      ).toBe(true)
    }
    expect(
      inbox.admit(
        bound,
        {
          ...event,
          sender_id: 'ou_friend',
          chat_id: 'oc_friend',
          message_id: 'om_over_limit',
          event_id: 'event-over-limit',
          create_time: '1800000000001'
        },
        1_800_000_001_000
      )
    ).toBe('busy')

    const reader = new Database(file)
    try {
      expect(
        reader
          .prepare('SELECT count FROM sender_rates WHERE account=? AND sender=?')
          .get(bound.account, 'ou_friend')
      ).toBeUndefined()
      expect(inbox.pending(bound.account)).toBe(FEISHU_MAX_PENDING_MESSAGES)
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
