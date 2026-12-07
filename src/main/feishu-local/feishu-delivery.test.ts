import Database from '../sqlite/sync-database'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { FeishuInbox } from './feishu-inbox'
import { deliverFeishuInboxRow } from './feishu-delivery'
import { groupKey } from './feishu-binding'
import type { FeishuGroupMessage } from './feishu-message'
import type { FeishuStore } from './feishu-store-ops'
import type { FeishuTransport } from './feishu-transport'

const pairing = {
  chat_type: 'p2p',
  message_type: 'text',
  sender_id: 'ou_owner',
  chat_id: 'oc_private',
  message_id: 'om_pair',
  event_id: 'pair',
  create_time: '1800000000000',
  content: 'pair'
} as const

const groupMessage: FeishuGroupMessage = {
  chat_type: 'topic_group',
  message_type: 'text',
  sender_id: 'ou_member',
  chat_id: 'oc_group',
  message_id: 'om_group',
  event_id: 'group',
  create_time: '1800000000001',
  content: 'hello',
  group: {
    chatId: 'oc_group',
    tenant: 'tenant',
    rootId: 'om_root',
    inThread: true,
    sender: 'ou_member'
  }
}

const runtimeFor = (
  linkedChat: () => unknown,
  start: () => Promise<{ initial: Delivery }>
): OrcaRuntimeService =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test seam only reads this subset of the runtime.
  ({
    getExternalConversationSeam: () => ({ linkedChat, start }),
    bots: { enabled: () => true, list: () => [] },
    botWork: { pullRequests: async () => [] },
    ensureStructuredAgentSessionHost: async () => {}
  }) as unknown as OrcaRuntimeService

it('uses one topic for every top-level message in the same ordinary group', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-ordinary-group-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [binding] = inbox.bindings('scope')
    const start = vi.fn(async () => ({ initial: { outcome: 'accepted' as const } }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acknowledgement only needs reply.
    const api = { reply: vi.fn(async () => {}) } as unknown as FeishuTransport
    const topics = new Set<string>()

    for (let index = 0; index < 21; index += 1) {
      const message: FeishuGroupMessage = {
        ...groupMessage,
        chat_type: 'group',
        message_id: `om_group_${index}`,
        event_id: `group-${index}`,
        group: {
          ...groupMessage.group,
          rootId: `om_group_${index}`,
          inThread: false
        }
      }
      expect(inbox.accept(binding, message)).toBe(true)
      topics.add(groupKey(binding, message.group).externalId)
      const row = inbox.next(added.account)
      expect(row?.mid).toBe(message.message_id)
      await expect(
        deliverFeishuInboxRow(
          runtimeFor(() => null, start),
          api,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
          inbox as unknown as FeishuStore,
          binding,
          row!,
          'agent',
          new AbortController().signal,
          () => true
        )
      ).resolves.toBe('accepted')
      inbox.finishReply(added.account, message.message_id, false)
    }

    expect(start).toHaveBeenCalledTimes(21)
    expect(topics.size).toBe(1)
    const reader = new Database(file)
    try {
      expect(
        reader
          .prepare('SELECT COUNT(*) AS count FROM group_topics WHERE account=?')
          .get(added.account)?.count
      ).toBe(1)
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('keeps separate topics for different roots in a topic group', () => {
  const binding = {
    account: 'account',
    bot: 'bot',
    app: 'app',
    owner: 'owner',
    chat: 'chat',
    pairedAt: 1,
    dmAllowlist: [],
    profile: null
  }
  const first = groupKey(binding, groupMessage.group).externalId
  const second = groupKey(binding, { ...groupMessage.group, rootId: 'om_other_root' }).externalId
  expect(first).not.toBe(second)
})

it('releases a group topic when its session cannot start', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-topic-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [binding] = inbox.bindings('scope')
    expect(inbox.accept(binding, groupMessage)).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_group')

    const runtime = runtimeFor(
      () => null,
      async () => {
        throw new Error('session start failed')
      }
    )

    await expect(
      deliverFeishuInboxRow(
        runtime,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup fails before the transport is used.
        {} as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        binding,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).rejects.toThrow('session start failed')

    const reader = new Database(file)
    try {
      expect(reader.prepare('SELECT COUNT(*) AS count FROM group_topics').get()?.count).toBe(0)
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('refreshes an existing group topic when a linked conversation continues', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-topic-age-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [binding] = inbox.bindings('scope')
    expect(inbox.accept(binding, groupMessage)).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_group')
    const key = groupKey(binding, groupMessage.group)
    const old = 1_700_000_000_000
    expect(inbox.claimGroupTopic(added.account, key.externalId, old)).toBe(true)

    const runtime = runtimeFor(
      () => ({}),
      async () => ({ initial: { outcome: 'accepted' } })
    )
    await deliverFeishuInboxRow(
      runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acknowledgement only needs reply.
      { reply: async () => {} } as unknown as FeishuTransport,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
      inbox as unknown as FeishuStore,
      binding,
      row!,
      'agent',
      new AbortController().signal,
      () => true
    )

    const reader = new Database(file)
    try {
      const topic = reader
        .prepare('SELECT last_seen_at FROM group_topics WHERE account=? AND group_key=?')
        .get(added.account, key.externalId)
      expect(topic?.last_seen_at).toBeGreaterThan(old)
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('settles a topic-cap refusal so a later message in the same topic is not stuck', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-topic-cap-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [binding] = inbox.bindings('scope')
    const now = 1_800_000_000_000
    for (let index = 0; index < 20; index += 1) {
      expect(inbox.claimGroupTopic(added.account, `occupied-${index}`, now)).toBe(true)
    }
    expect(inbox.accept(binding, groupMessage)).toBe(true)
    expect(
      inbox.accept(binding, {
        ...groupMessage,
        message_id: 'om_group_later',
        event_id: 'group-later'
      })
    ).toBe(true)
    const first = inbox.next(added.account)
    expect(first?.mid).toBe('om_group')

    const runtime = runtimeFor(
      () => null,
      async () => {
        throw new Error('a capped topic must not start a session')
      }
    )
    const outcome = await deliverFeishuInboxRow(
      runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the busy path only replies.
      { reply: vi.fn(async () => {}) } as unknown as FeishuTransport,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
      inbox as unknown as FeishuStore,
      binding,
      first!,
      'agent',
      new AbortController().signal,
      () => true
    )
    expect(outcome).toBe('busy')
    expect(inbox.next(added.account)?.mid).toBe('om_group_later')

    const reader = new Database(file)
    try {
      expect(
        reader
          .prepare(
            'SELECT reply_done,body IS NULL AS bodyCleared,group_body IS NULL AS groupBodyCleared FROM inbox WHERE mid=?'
          )
          .get('om_group')
      ).toEqual({ reply_done: 1, bodyCleared: 1, groupBodyCleared: 1 })
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('accepts a new group topic after one capacity slot is released', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-topic-release-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [binding] = inbox.bindings('scope')
    const now = 1_800_000_000_000
    for (let index = 0; index < 20; index += 1) {
      expect(inbox.claimGroupTopic(added.account, `occupied-${index}`, now)).toBe(true)
    }
    inbox.releaseGroupTopic(added.account, 'occupied-0')
    expect(inbox.accept(binding, groupMessage)).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_group')

    const start = vi.fn(async () => ({ initial: { outcome: 'accepted' as const } }))
    await expect(
      deliverFeishuInboxRow(
        runtimeFor(() => null, start),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acknowledgement only needs reply.
        { reply: vi.fn(async () => {}) } as unknown as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        binding,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).resolves.toBe('accepted')
    expect(start).toHaveBeenCalledOnce()

    const reader = new Database(file)
    try {
      const key = groupKey(binding, groupMessage.group)
      expect(
        reader
          .prepare('SELECT COUNT(*) AS count FROM group_topics WHERE account=?')
          .get(added.account)?.count
      ).toBe(20)
      expect(
        reader
          .prepare('SELECT 1 FROM group_topics WHERE account=? AND group_key=?')
          .get(added.account, key.externalId)
      ).toBeDefined()
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('does not start a turn for a group message whose sender was removed in flight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-reaction-rule-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [initial] = inbox.bindings('scope')
    expect(inbox.accept(initial, groupMessage)).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_group')

    inbox.updateRules(added.account, [], { chatIds: ['oc_group'], senders: [] })
    const [current] = inbox.bindings('scope')
    const start = vi.fn(async () => ({ initial: { outcome: 'accepted' as const } }))
    const addReaction = vi.fn(async () => 'reaction_1')
    await expect(
      deliverFeishuInboxRow(
        runtimeFor(() => null, start),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test only reads the reaction seam.
        { addReaction } as unknown as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        current,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).resolves.toBe('ignored')
    expect(start).not.toHaveBeenCalled()
    expect(addReaction).not.toHaveBeenCalled()
    expect(inbox.next(added.account)).toBeUndefined()

    const reader = new Database(file)
    try {
      expect(
        reader
          .prepare(
            'SELECT reply_done,body IS NULL AS bodyCleared,group_body IS NULL AS groupBodyCleared FROM inbox WHERE mid=?'
          )
          .get('om_group')
      ).toEqual({ reply_done: 1, bodyCleared: 1, groupBodyCleared: 1 })
      expect(reader.prepare('SELECT COUNT(*) AS count FROM group_topics').get()?.count).toBe(0)
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('drops a revoked group sender without a busy hint when every topic is taken', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-revoked-topic-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [initial] = inbox.bindings('scope')
    expect(inbox.accept(initial, groupMessage)).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_group')

    inbox.updateRules(added.account, [], { chatIds: ['oc_group'], senders: [] })
    const [current] = inbox.bindings('scope')
    const now = 1_800_000_000_000
    for (let index = 0; index < 20; index += 1) {
      expect(inbox.claimGroupTopic(added.account, `occupied-${index}`, now)).toBe(true)
    }

    const start = vi.fn(async () => ({ initial: { outcome: 'accepted' as const } }))
    const reply = vi.fn(async () => {})
    await expect(
      deliverFeishuInboxRow(
        runtimeFor(() => null, start),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the revoked path only replies.
        { reply } as unknown as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        current,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).resolves.toBe('ignored')
    expect(start).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
    expect(inbox.next(added.account)).toBeUndefined()

    const reader = new Database(file)
    try {
      expect(
        reader
          .prepare(
            'SELECT reply_done,body IS NULL AS bodyCleared,group_body IS NULL AS groupBodyCleared FROM inbox WHERE mid=?'
          )
          .get('om_group')
      ).toEqual({ reply_done: 1, bodyCleared: 1, groupBodyCleared: 1 })
      expect(reader.prepare('SELECT COUNT(*) AS count FROM group_topics').get()?.count).toBe(20)
    } finally {
      reader.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

const dmMessage = {
  chat_type: 'p2p',
  message_type: 'text',
  sender_id: 'ou_friend',
  chat_id: 'oc_friend',
  message_id: 'om_dm',
  event_id: 'dm',
  create_time: '1800000000001',
  content: 'hello from a member'
} as const

it('does not start a turn for a member DM blocked in flight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-dm-rule-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      dmAllowlist: ['ou_friend']
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [initial] = inbox.bindings('scope')
    expect(inbox.accept(initial, dmMessage)).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_dm')

    inbox.updateRules(added.account, [], undefined)
    const [current] = inbox.bindings('scope')
    const start = vi.fn(async () => ({ initial: { outcome: 'accepted' as const } }))
    await expect(
      deliverFeishuInboxRow(
        runtimeFor(() => null, start),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the denied path never touches the transport.
        {} as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        current,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).resolves.toBe('ignored')
    expect(start).not.toHaveBeenCalled()
    expect(inbox.next(added.account)).toBeUndefined()
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('still starts a turn for the owner DM after the allowlist changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-owner-dm-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      dmAllowlist: ['ou_friend']
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [initial] = inbox.bindings('scope')
    expect(
      inbox.accept(initial, {
        ...dmMessage,
        sender_id: 'ou_owner',
        chat_id: 'oc_private',
        message_id: 'om_owner',
        event_id: 'owner'
      })
    ).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_owner')

    inbox.updateRules(added.account, [], undefined)
    const [current] = inbox.bindings('scope')
    const start = vi.fn(async () => ({ initial: { outcome: 'accepted' as const } }))
    await expect(
      deliverFeishuInboxRow(
        runtimeFor(() => null, start),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acknowledgement only needs a reaction seam.
        { addReaction: vi.fn(async () => 'reaction_1') } as unknown as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        current,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).resolves.toBe('accepted')
    expect(start).toHaveBeenCalledOnce()
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('settles a refused member DM so a review row can expire', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-dm-refused-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      dmAllowlist: ['ou_friend']
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [binding] = inbox.bindings('scope')
    expect(inbox.accept(binding, dmMessage)).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_dm')

    await expect(
      deliverFeishuInboxRow(
        runtimeFor(
          () => null,
          async () => ({ initial: { outcome: 'refused', reason: 'agent_not_reachable' } })
        ),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refusal is settled without the transport.
        {} as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        binding,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).resolves.toBe('review')

    const now = 1_700_000_000_000
    const reader = new Database(file)
    try {
      expect(
        reader.prepare('SELECT reply_done,review FROM inbox WHERE mid=?').get('om_dm')
      ).toEqual({ reply_done: 1, review: 1 })
      reader
        .prepare('UPDATE inbox SET created_at=? WHERE mid=?')
        .run(now - 30 * 24 * 60 * 60_000 - 1, 'om_dm')
    } finally {
      reader.close()
    }

    inbox.cleanup(now)
    const after = new Database(file)
    try {
      expect(
        after.prepare('SELECT COUNT(*) AS count FROM inbox WHERE mid=?').get('om_dm')?.count
      ).toBe(0)
    } finally {
      after.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('settles an unknown group delivery so the next message in the topic can start', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-delivery-group-unknown-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', {
      appId: 'cli_example',
      sealedSecret: 'sealed',
      group: { chatIds: ['oc_group'], senders: ['ou_member'] }
    })
    expect(inbox.pair('scope', added, pairing)).toBe(true)
    const [binding] = inbox.bindings('scope')
    expect(inbox.accept(binding, groupMessage)).toBe(true)
    expect(
      inbox.accept(binding, {
        ...groupMessage,
        message_id: 'om_group_later',
        event_id: 'group-later'
      })
    ).toBe(true)
    const row = inbox.next(added.account)
    expect(row?.mid).toBe('om_group')

    await expect(
      deliverFeishuInboxRow(
        runtimeFor(
          () => null,
          async () => ({ initial: { outcome: 'unknown', reason: 'writer_failed' } })
        ),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unknown delivery is settled without the transport.
        {} as FeishuTransport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        binding,
        row!,
        'agent',
        new AbortController().signal,
        () => true
      )
    ).resolves.toBe('review')

    expect(inbox.next(added.account)?.mid).toBe('om_group_later')
    expect(await inbox.needsReview(added.account)).toBe(true)
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
