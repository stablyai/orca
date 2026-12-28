import { describe, expect, it } from 'vitest'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import {
  installLocalThreadMute,
  LocalConnectorAdmission,
  MAX_TEAMMATE_CONTEXT_LINES
} from './admission'

function makeBot(
  overrides: { paused?: boolean; members?: { id: string; workspaceId: string }[] } = {}
) {
  return makeTestBot({
    id: 'bot-scout',
    name: 'Scout',
    paused: overrides.paused ?? false,
    members: (overrides.members ?? [{ id: 'u-member', workspaceId: 'acct-1' }]).map((m) => ({
      id: m.id,
      name: m.id,
      source: 'lark' as const,
      workspaceId: m.workspaceId
    }))
  })
}

describe('LocalConnectorAdmission invariants', () => {
  it('drains teammate context synchronously before dispatch and restores idempotently in order on failure', () => {
    const admission = new LocalConnectorAdmission('lark')
    const bot = makeBot()
    const thread = { kind: 'group' as const, chatId: 'grp-1', threadId: 'th-1' }

    const buffered = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-teammate', name: 'Nora' },
      text: 'node-b cpu spiked',
      bufferTeammate: true
    })
    expect(buffered).toEqual({ kind: 'ignore' })

    // Non-dispatchable content must not consume buffered teammate lines.
    const sticker = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-member' },
      text: null,
      hasContent: false,
      bufferTeammate: true
    })
    expect(sticker).toEqual({ kind: 'no_content', role: 'member' })

    // Two concurrent authorized messages: only the first receives the buffered lines.
    const first = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-member' },
      text: 'check node-b',
      bufferTeammate: true
    })
    const concurrent = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-owner' },
      text: 'also check logs',
      bufferTeammate: true
    })
    expect(first.kind).toBe('admit')
    expect(concurrent.kind).toBe('admit')
    if (first.kind !== 'admit' || concurrent.kind !== 'admit') {
      throw new Error('expected admit')
    }
    expect(first.takeTeammateContext()).toEqual([
      { userId: 'u-teammate', name: 'Nora', text: 'node-b cpu spiked' }
    ])
    expect(concurrent.takeTeammateContext()).toEqual([])

    // Another teammate line arrives while the first dispatch is in flight, then the first fails.
    admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-teammate', name: 'Nora' },
      text: 'memory is at 95%',
      bufferTeammate: true
    })
    first.restoreTeammateContext()
    first.restoreTeammateContext() // idempotent

    const retry = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-member' },
      text: 'retry check',
      bufferTeammate: true
    })
    expect(retry.kind).toBe('admit')
    if (retry.kind === 'admit') {
      expect(retry.takeTeammateContext()).toEqual([
        { userId: 'u-teammate', name: 'Nora', text: 'node-b cpu spiked' },
        { userId: 'u-teammate', name: 'Nora', text: 'memory is at 95%' }
      ])
    }

    // Buffer is bounded to MAX_TEAMMATE_CONTEXT_LINES.
    for (let i = 0; i < MAX_TEAMMATE_CONTEXT_LINES + 5; i += 1) {
      admission.evaluate(bot, 'u-owner', {
        accountId: 'acct-1',
        place: thread,
        author: { id: 'u-teammate' },
        text: `line-${i}`,
        bufferTeammate: true
      })
    }
    const capped = admission.evaluate(bot, 'u-owner', {
      accountId: 'acct-1',
      place: thread,
      author: { id: 'u-owner' },
      text: 'summarize',
      bufferTeammate: true
    })
    expect(capped.kind).toBe('admit')
    if (capped.kind === 'admit') {
      const lines = capped.takeTeammateContext()
      expect(lines).toHaveLength(MAX_TEAMMATE_CONTEXT_LINES)
      expect(lines[0]?.text).toBe('line-5')
    }
  })

  it('lets a person, never another bot, bring the assistant back into a thread it left', () => {
    installLocalThreadMute('lark', { isMuted: () => true, unmute: async () => {} })
    try {
      const admission = new LocalConnectorAdmission('lark')
      const asks = (fromBot: boolean) =>
        admission.evaluate(makeBot(), 'u-owner', {
          accountId: 'acct-1',
          place: { kind: 'group', chatId: 'grp-1', threadId: 'th-1' },
          author: { id: 'u-member', fromBot },
          text: 'one more thing',
          mentioned: true
        })
      expect(asks(true)).toEqual({ kind: 'ignore', muted: true })
      expect(asks(false)).toMatchObject({ kind: 'admit', reopenedLeftThread: true })
    } finally {
      installLocalThreadMute('lark', null)
    }
  })
})
