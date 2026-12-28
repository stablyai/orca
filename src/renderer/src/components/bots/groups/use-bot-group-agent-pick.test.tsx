// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearDraftMemoryForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { resetNativeChatComposerDraftPersistenceForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'

const host = vi.hoisted(() => {
  /** Answers each pick still being saved, in the order they were made. */
  const answers: ((ok: boolean) => void)[] = []
  const posts: string[] = []
  const errors: string[] = []
  return { answers, posts, errors }
})

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: () =>
    new Promise((resolve) => host.answers.push((ok) => resolve({ ok })))
}))

vi.mock('@/lib/bot-hosts', () => ({
  botTarget: () => ({ kind: 'local' }),
  callBotRpc: async (_group: unknown, _method: string, params: { text: string }) => {
    host.posts.push(params.text)
    return { message: { id: params.text } }
  }
}))

import { useNativeChatHarnessSwitch } from '../../native-chat/session/options/structured/use-native-chat-harness-switch'
import type { BotGroupSession } from './BotGroupSessionReader'
import { useBotGroupComposerTransport } from './use-bot-group-composer-transport'

const LOCAL = { kind: 'local' } as const
const BOTS = [
  makeTestBot({ id: 'scout', name: 'Scout' }),
  makeTestBot({ id: 'sage', name: 'Sage' })
]
const ROOM: BotGroup = {
  id: 'room',
  hostId: 'local',
  name: 'Release',
  folder: 'release',
  folderWorkspaceId: 'ws-1',
  replyMode: { kind: 'all' },
  revision: 1,
  members: [
    { botId: 'scout', sessionId: 'scout-chat' },
    { botId: 'sage', sessionId: 'sage-chat' }
  ],
  createdAt: 1
}

function useMember(sessionId: string) {
  const harnessSwitch = useNativeChatHarnessSwitch({
    sessionId,
    target: LOCAL,
    activeAgent: 'claude',
    fence: 1,
    transportEnabled: true,
    needsStagedTarget: true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the transport reads only a member's chat id and switcher here.
  return { sessionId, harnessSwitch } as BotGroupSession
}

/** The room's composer over both members' real switchers. */
function openRoom() {
  let props: { to: 'scout' | 'sage'; roomId: string } = { to: 'scout', roomId: ROOM.id }
  const { result, rerender, unmount } = renderHook(
    ({ to, roomId }: typeof props) => {
      const members = { scout: useMember('scout-chat'), sage: useMember('sage-chat') }
      return useBotGroupComposerTransport({
        roomId,
        threadId: undefined,
        group: ROOM,
        bots: BOTS,
        chosen: members[to],
        onSent: () => {},
        onError: (error) => void (error && host.errors.push(error))
      })
    },
    { initialProps: props }
  )
  const show = (next: Partial<typeof props>): void => {
    props = { ...props, ...next }
    rerender(props)
  }
  return {
    result,
    address: (to: 'scout' | 'sage') => show({ to }),
    leave: () => show({ roomId: 'other-room' }),
    /** Another tab shows, or the room's own tab closes. */
    close: unmount,
    pick: (agent: string) =>
      act(async () => void result.current.transport.harnessSwitch?.switchTo(agent)),
    /** Starts a post; `sent` is its outcome once it has one. */
    post: async (
      text: string,
      prepared?: Promise<{ text: string; attachments: [] }>,
      images: string[] = []
    ) => {
      const outcome: { sent?: boolean | 'queued' } = {}
      await act(async () => {
        const request = prepared && { prepareAttachments: () => prepared }
        void Promise.resolve(
          result.current.transport.send(
            text,
            images.map((path) => ({ id: path, path })),
            request
          )
        ).then((sent) => {
          outcome.sent = sent
        })
      })
      return outcome
    }
  }
}

const answer = (index: number, ok: boolean) => act(async () => host.answers[index](ok))

describe('useBotGroupAgentPick', () => {
  beforeEach(async () => {
    host.answers.length = 0
    host.posts.length = 0
    host.errors.length = 0
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    resetNativeChatComposerDraftLoadForTests()
    await hydrateNativeChatComposerDrafts()
  })

  afterEach(async () => {
    await act(async () => host.answers.forEach((settle) => settle(true)))
    cleanup()
    clearDraftMemoryForTests()
    resetNativeChatComposerDraftPersistenceForTests()
    setNativeChatComposerDraftStorageForTests(null)
  })

  it("holds a post for its own bot's pick, whatever another bot's pick does", async () => {
    const room = openRoom()
    await room.pick('codex')
    room.address('sage')
    await room.pick('codex')
    await answer(1, true)
    await room.post('@Sage hello')
    expect(host.posts).toEqual(['@Sage hello'])

    await room.post('@Scout hello')
    expect(host.posts).toEqual(['@Sage hello'])
    await answer(0, true)
    expect(host.posts).toEqual(['@Sage hello', '@Scout hello'])
  })

  it('holds a post for the newest pick, without waiting for the one it replaced', async () => {
    const room = openRoom()
    await room.pick('codex')
    const post = await room.post('@Scout hello')
    await room.pick('pi')
    await answer(0, true)
    expect(host.posts).toEqual([])
    await answer(1, false)
    expect(host.posts).toEqual([])
    expect(post.sent).toBe(false)

    await room.pick('codex')
    await room.post('@Scout again')
    await room.pick('pi')
    await answer(3, true)
    expect(host.posts).toEqual(['@Scout again'])
  })

  it.each(['before the post', 'while the post waits'])(
    "stops a post to both bots when one's pick, made %s, fails before the other's settles",
    async (made) => {
      const room = openRoom()
      await room.pick('codex')
      room.address('sage')
      await room.pick('codex')
      await answer(1, true)
      if (made === 'before the post') {
        await room.pick('pi')
      }
      const post = await room.post('hello')
      if (made === 'while the post waits') {
        await room.pick('pi')
      }
      await answer(2, false)
      expect(post.sent).toBe(false)
      expect(host.errors).toEqual([expect.stringContaining('Codex')])

      await answer(0, true)
      expect(host.posts).toEqual([])
    }
  )

  it('stops a post whose pick fails while its files upload', async () => {
    const room = openRoom()
    await room.pick('codex')
    let uploaded!: (value: { text: string; attachments: [] }) => void
    const post = await room.post('@Scout look', new Promise((resolve) => (uploaded = resolve)))
    await answer(0, false)
    expect(post.sent).toBe(false)
    expect(host.errors).toHaveLength(1)

    await room.post('@Scout still Claude')
    expect(host.posts).toEqual(['@Scout still Claude'])
    await act(async () => uploaded({ text: '@Scout look', attachments: [] }))
    expect(host.posts).toEqual(['@Scout still Claude'])
  })

  it('stops a post whose pick is made and fails while its files upload', async () => {
    const room = openRoom()
    await room.pick('codex')
    await answer(0, true)
    const post = await room.post('@Scout look', new Promise(() => {}))
    room.address('sage')
    await room.pick('codex')
    await answer(1, false)
    expect(host.errors).toEqual([])
    room.address('scout')
    await room.pick('pi')
    await answer(2, false)
    expect(post.sent).toBe(false)
    expect(host.errors).toEqual([expect.stringContaining('Codex')])
  })

  it('holds a command-like post with images for every bot it names', async () => {
    const room = openRoom()
    await room.pick('codex')
    await room.post('@Sage /compact and @Scout look', undefined, ['shot.png'])
    expect(host.posts).toEqual([])
    await answer(0, true)
    expect(host.posts).toEqual(['@Sage /compact and @Scout look'])
  })

  it("holds an answer to a bot's question for that bot's pick", async () => {
    const room = openRoom()
    await room.pick('codex')
    await act(async () => void room.result.current.post('@Scout yes'))
    expect(host.posts).toEqual([])
    await answer(0, true)
    expect(host.posts).toEqual(['@Scout yes'])
  })

  it('holds a post in a reopened room for a pick made before the room closed', async () => {
    const before = openRoom()
    await before.pick('codex')
    before.close()

    const room = openRoom()
    const post = await room.post('@Scout hello')
    expect(host.posts).toEqual([])
    await answer(0, false)
    expect(host.posts).toEqual([])
    expect(post.sent).toBe(false)

    room.close()
    await openRoom().post('@Scout again')
    expect(host.posts).toEqual(['@Scout again'])
  })

  it.each([
    { earlier: 'also fails', settled: 'after', saved: false, keeps: 'Claude' },
    { earlier: 'is saved meanwhile', settled: 'after', saved: true, keeps: 'Codex' },
    { earlier: 'was saved before it', settled: 'before', saved: true, keeps: 'Codex' }
  ])(
    'names $keeps when the newest pick fails and the earlier one $earlier',
    async ({ settled, saved, keeps }) => {
      const room = openRoom()
      await room.pick('codex')
      if (settled === 'before') {
        await answer(0, saved)
      }
      await room.pick('pi')
      await room.post('@Scout hello')
      if (settled === 'after') {
        await answer(0, saved)
      }
      await answer(1, false)
      expect(host.errors).toEqual([expect.stringContaining(keeps)])
    }
  )

  it('names the running agent when a pick fails after two others that never saved', async () => {
    const room = openRoom()
    await room.pick('codex')
    await room.pick('pi')
    await answer(0, false)
    await answer(1, false)
    await room.pick('pi')
    await room.post('@Scout hello')
    await answer(2, false)
    expect(host.errors).toEqual([expect.stringContaining('Claude')])
  })

  it('hands a post back when the owner dismisses it before its pick is saved', async () => {
    const room = openRoom()
    await room.pick('codex')
    const post = await room.post('@Scout hello')
    expect(room.result.current.pendingPost?.savingPick).toBe(true)
    await act(async () => room.result.current.discardPendingPost())
    expect(post.sent).toBe(false)
    expect(host.posts).toEqual([])
  })

  // The owner can leave the room on any tick between a pick being saved and its post going out.
  it.each(Array.from({ length: 12 }, (_, ticks) => ticks))(
    'leaves no held post behind in the next room when the owner leaves %i ticks after its pick is saved',
    async (ticks) => {
      const room = openRoom()
      await room.pick('codex')
      await room.post('@Scout hello')
      host.answers[0](true)
      for (let tick = 0; tick < ticks; tick++) {
        await Promise.resolve()
      }
      room.leave()
      await act(async () => {})
      expect(room.result.current.pendingPost).toBeNull()
      expect(room.result.current.transport.sendOut).toBe(false)
    }
  )
})
