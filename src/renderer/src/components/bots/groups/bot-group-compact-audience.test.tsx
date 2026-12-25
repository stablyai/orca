// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import { botGroupPostReach } from '../../../../../shared/bots/groups/bot-group-post-reach'
import type { BotGroupMessage } from '../../../../../shared/bots/bot-group'
import {
  compactAudienceCases,
  compactLabel,
  compactRoom,
  compactRoomBots
} from '../../../../../shared/bots/groups/bot-group-compact-audience.test-fixture'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { classifyNativeChatSend } from '../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../native-chat/drafts/native-chat-composer-draft-storage'
import { hydrateNativeChatComposerDrafts } from '../../native-chat/drafts/native-chat-composer-draft-load'
import { updateNativeChatComposerDraft } from '../../native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../native-chat/drafts/native-chat-draft-reset'
import {
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget
} from '../../native-chat/composer/reply/native-chat-reply-target'
import { useNativeChatStructuredComposerSend } from '../../native-chat/composer/submit/use-native-chat-structured-composer-send'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', async (original) => ({
  ...(await original<typeof BotHosts>()),
  callBotRpc: rpc
}))
vi.mock('@/components/native-chat/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: vi.fn()
}))

import { useBotGroupComposerRoom } from './use-bot-group-composer-room'
import { useBotGroupComposerTransport } from '../use-bot-group-composer-transport'

const scope = 'bot-group:group-1'
const bots = compactRoomBots.map((bot) => makeTestBot({ ...bot, hostId: 'local' }))

function composer(group: ReturnType<typeof compactRoom>, images: { id: string; path: string }[]) {
  return renderHook(() => {
    const { room, recipientId } = useBotGroupComposerRoom(scope, group, bots, () => {})
    const { transport } = useBotGroupComposerTransport({
      roomId: group.id,
      threadId: undefined,
      group,
      bots,
      chosen: undefined,
      onSent: () => {},
      onError: () => {}
    })
    const send = useNativeChatStructuredComposerSend({
      agent: 'claude',
      draftScopeKey: scope,
      imageAttachments: images,
      structuredTransport: transport,
      isComposing: () => false,
      classifySend: (text) => classifyNativeChatSend(text, [{ name: 'compact' }], null, '/'),
      clearSkillOrigin: () => {},
      setDraft: () => {},
      setCaret: () => {}
    })
    return { room, recipientId, send }
  })
}

function pickReply(groupBotId: string) {
  setNativeChatReplyTarget(scope, {
    id: 'reply-1',
    messageId: 'm-1',
    author: 'agent',
    groupBotId,
    excerpt: 'Friday starts at 14:10.'
  })
}

beforeEach(async () => {
  localStorage.clear()
  rpc.mockReset()
  rpc.mockImplementation(async (_group, _method, { messageId, text }) => ({
    message: {
      id: messageId,
      groupId: 'group-1',
      sequence: 1,
      author: { kind: 'owner' },
      text,
      createdAt: 1,
      turns: []
    } satisfies BotGroupMessage
  }))
  resetNativeChatReplyTargetsForTests()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
})
afterEach(cleanup)

it.each(compactAudienceCases)(
  'compacts who the label names: $title',
  async ({ replyMode, reply, draft, named, picked }) => {
    const group = compactRoom(replyMode)
    if (reply) {
      pickReply(reply)
    }
    updateNativeChatComposerDraft(scope, { text: draft }, 'immediate')
    const { result } = composer(group, [])
    // A typed name beats Reply, and Reply beats the Replies setting.
    const ids = named.length > 0 ? named : reply ? [reply] : picked
    expect(result.current.room?.replies?.label(draft)).toBe(
      compactLabel(ids, named.length === 0 && !reply)
    )
    expect(result.current.recipientId).toBe(ids.length === 1 ? ids[0] : null)

    await act(async () => {
      await result.current.send(draft)
    })
    const sent: string = rpc.mock.calls[0]![2].text
    if (ids.length === 0) {
      expect(() => botGroupPostReach(sent, 0, group, bots)).toThrow()
      return
    }
    expect(botGroupPostReach(sent, 0, group, bots)).toEqual({
      audience: ids,
      command: {
        name: 'compact',
        ...(draft.includes('keep') ? { instructions: 'keep what @Scout said' } : {})
      }
    })
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  }
)

it('keeps the quote on words, and on a post whose image makes it words', async () => {
  const group = compactRoom({ kind: 'bot', botId: 'scout' })
  for (const [draft, images] of [
    ['Please /compact later', []],
    ['@Sage /compact', [{ id: 'image-1', path: '/tmp/map.png' }]]
  ] as const) {
    pickReply('sage')
    updateNativeChatComposerDraft(scope, { text: draft }, 'immediate')
    const { result, unmount } = composer(group, [...images])
    await act(async () => {
      await result.current.send(draft)
    })
    const { text, images: paths } = rpc.mock.lastCall![2]
    expect(text).toContain('> Friday starts at 14:10.')
    expect(botGroupPostReach(text, paths?.length ?? 0, group, bots)).toEqual({ audience: ['sage'] })
    unmount()
  }
})
