import Database from '../sqlite/sync-database'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { clearFeishuAckReactions } from './feishu-reactions'
import type { FeishuStore } from './feishu-store-ops'
import { FEISHU_REACTION_CLEANUP_MAX_AGE_MS } from './feishu-resource-limits'
import { clearConnectionReactions } from './feishu-connection-reaction-cleanup'

it('keeps an old settled message until its reaction cleanup is recorded', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'))
  const dir = await mkdtemp(join(tmpdir(), 'feishu-reaction-cleanup-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  try {
    const added = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    inbox.pair('scope', added, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_pair',
      event_id: 'pair',
      create_time: '1800000000000',
      content: 'pair'
    })
    const [binding] = inbox.bindings('scope')
    inbox.accept(binding, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_reaction',
      event_id: 'reaction',
      create_time: '1800000000001',
      content: 'hello'
    })
    inbox.finishReply(added.account, 'om_reaction', false)
    expect(inbox.startReaction(added.account, 'om_reaction', 1)).toBe(true)
    inbox.reactionAdded(added.account, 'om_reaction', 'reaction_1')

    const later = Date.now() + 8 * 24 * 60 * 60_000
    inbox.cleanup(later)
    const reader = new Database(file)
    try {
      expect(
        reader.prepare('SELECT COUNT(*) AS count FROM inbox WHERE mid=?').get('om_reaction')?.count
      ).toBe(1)
    } finally {
      reader.close()
    }

    inbox.reactionRemoved(added.account, 'om_reaction')
    inbox.cleanup(later)
    const after = new Database(file)
    try {
      expect(
        after.prepare('SELECT COUNT(*) AS count FROM inbox WHERE mid=?').get('om_reaction')?.count
      ).toBe(0)
    } finally {
      after.close()
    }
  } finally {
    inbox.close()
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('clears every reaction batch past the first page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-reaction-batches-'))
  const inbox = new FeishuInbox(join(dir, 'inbox.sqlite'))
  try {
    const added = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    inbox.pair('scope', added, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_pair',
      event_id: 'pair',
      create_time: '1800000000000',
      content: 'pair'
    })
    const [binding] = inbox.bindings('scope')
    for (let index = 0; index < 40; index += 1) {
      const mid = `om_reaction_${index}`
      inbox.accept(binding, {
        chat_type: 'p2p',
        message_type: 'text',
        sender_id: 'ou_owner',
        chat_id: 'oc_private',
        message_id: mid,
        event_id: `reaction-${index}`,
        create_time: '1800000000001',
        content: 'hello'
      })
      inbox.finishReply(added.account, mid, false)
      expect(inbox.startReaction(added.account, mid, 1)).toBe(true)
      inbox.reactionAdded(added.account, mid, `reaction_${index}`)
    }
    const removeReaction = vi.fn(async () => {})

    await expect(
      clearFeishuAckReactions(
        { removeReaction },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as Pick<
          FeishuStore,
          'reactionCandidates' | 'reactionState' | 'reactionRemoved' | 'reactionCleanupFailed'
        >,
        added.account,
        Date.now(),
        32,
        true
      )
    ).resolves.toBe(false)
    expect(removeReaction).toHaveBeenCalledTimes(40)
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('expires a reaction that cannot be removed so inbox cleanup can proceed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-reaction-expiry-'))
  const file = join(dir, 'inbox.sqlite')
  const inbox = new FeishuInbox(file)
  const now = Date.now()
  try {
    const added = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    inbox.pair('scope', added, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_pair',
      event_id: 'pair',
      create_time: '1800000000000',
      content: 'pair'
    })
    const [binding] = inbox.bindings('scope')
    inbox.accept(binding, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_stuck',
      event_id: 'stuck',
      create_time: '1800000000001',
      content: 'hello'
    })
    inbox.finishReply(added.account, 'om_stuck', false)
    expect(inbox.startReaction(added.account, 'om_stuck', now)).toBe(true)
    inbox.reactionAdded(added.account, 'om_stuck', 'reaction_stuck')
    const raw = new Database(file)
    try {
      raw
        .prepare('UPDATE inbox SET reaction_at=?,created_at=? WHERE account=? AND mid=?')
        .run(
          now - FEISHU_REACTION_CLEANUP_MAX_AGE_MS - 1,
          now - 8 * 24 * 60 * 60_000,
          added.account,
          'om_stuck'
        )
    } finally {
      raw.close()
    }

    await expect(
      clearFeishuAckReactions(
        {
          removeReaction: vi.fn(async () => {
            throw new Error('permanent failure')
          })
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as Pick<
          FeishuStore,
          'reactionCandidates' | 'reactionState' | 'reactionRemoved' | 'reactionCleanupFailed'
        >,
        added.account,
        now,
        32,
        true
      )
    ).resolves.toBe(true)
    expect(await inbox.reactionState(added.account, 'om_stuck')).toMatchObject({
      state: 'orphaned'
    })

    inbox.cleanup(now)
    const after = new Database(file)
    try {
      expect(
        after.prepare('SELECT COUNT(*) AS count FROM inbox WHERE mid=?').get('om_stuck')?.count
      ).toBe(0)
    } finally {
      after.close()
    }
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

it('retains reaction records when the transport is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-reaction-transport-'))
  const inbox = new FeishuInbox(join(dir, 'inbox.sqlite'))
  try {
    const added = inbox.add('scope', 'bot', { appId: 'cli_example', sealedSecret: 'sealed' })
    inbox.pair('scope', added, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_pair',
      event_id: 'pair',
      create_time: '1800000000000',
      content: 'pair'
    })
    const [binding] = inbox.bindings('scope')
    inbox.accept(binding, {
      chat_type: 'p2p',
      message_type: 'text',
      sender_id: 'ou_owner',
      chat_id: 'oc_private',
      message_id: 'om_orphan',
      event_id: 'orphan',
      create_time: '1800000000001',
      content: 'hello'
    })
    inbox.finishReply(added.account, 'om_orphan', false)
    expect(inbox.startReaction(added.account, 'om_orphan', Date.now())).toBe(true)
    inbox.reactionAdded(added.account, 'om_orphan', 'reaction_orphan')

    await expect(
      clearConnectionReactions(
        Promise.reject(new Error('transport unavailable')),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FeishuInbox implements the store contract synchronously.
        inbox as unknown as FeishuStore,
        added.account
      )
    ).rejects.toThrow('Feishu reactions could not be removed')
    expect(await inbox.reactionState(added.account, 'om_orphan')).toMatchObject({
      id: 'reaction_orphan',
      state: 'added'
    })
  } finally {
    inbox.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
