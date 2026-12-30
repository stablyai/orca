import AsyncStorage from '@react-native-async-storage/async-storage'
import type { ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMessage } from '../../../src/shared/bots/groups/bot-group'
import { BotGroupSend } from '../../../src/shared/bots/groups/bot-group-command-schemas'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PendingNativeChatImage } from '../session/native-chat/composer/attachments/mobile-native-chat-image-attachment'
import './use-mobile-bot-group-send'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('../i18n/mobile-i18n', () => ({ translate: (_key: string, words: string) => words }))

const group: BotGroup = {
  id: 'group-1',
  hostId: 'local',
  name: 'Release crew',
  folder: 'release-crew',
  folderWorkspaceId: 'ws-1',
  replyMode: { kind: 'all' },
  revision: 1,
  members: [{ botId: 'scout', sessionId: 'session-scout' }],
  createdAt: 1
}

const STORAGE_KEY = 'orca:terminalDrafts:host:bot-groups%3Agroup-1'
const mounted: ReactTestRenderer[] = []

afterEach(async () => {
  const { act } = await import('react-test-renderer')
  while (mounted.length > 0) {
    const renderer = mounted.pop()
    act(() => renderer?.unmount())
  }
  await AsyncStorage.removeItem(STORAGE_KEY)
})

/** Opens the room on a page of its own, which knows only what the last one saved. */
async function openRoom(posts: Map<string, BotGroupMessage>, roomId = group.id) {
  vi.resetModules()
  const { createElement } = await import('react')
  const { act, create } = await import('react-test-renderer')
  const { useMobileBotGroupDraft } = await import('./use-mobile-bot-group-draft')
  const { useMobileBotGroupRoomError, useMobileBotGroupSend } =
    await import('./use-mobile-bot-group-send')
  const { updateMobileNativeChatDraftInputs, useMobileNativeChatDraftInputs } =
    await import('../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs')
  const { loadMobileNativeChatDrafts, flushMobileNativeChatDraftSave } =
    await import('../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence')
  const { resetDurableDraftRowsForTests } = await import('../drafts/durable-draft-rows')
  const { markRpcDeliveryUnknown } = await import('../transport/rpc/rpc-delivery-ambiguity')
  let replyIsLost = false
  let holdSend: Promise<void> | null = null
  const client: RpcClient = {
    // Like the host, it stores an id once and answers it again.
    sendRequest: async (_method, params) => {
      const { messageId: id, text } = BotGroupSend.parse(params)
      const message = posts.get(id) ?? {
        id,
        groupId: group.id,
        sequence: posts.size + 1,
        author: { kind: 'owner' },
        text,
        createdAt: 1,
        turns: []
      }
      posts.set(id, message)
      if (holdSend) {
        await holdSend
      }
      if (replyIsLost) {
        throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
      }
      return { id: 'request', ok: true, result: { message } }
    },
    subscribe: () => () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    updateTerminalSubscriptionViewport: () => {},
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  let shown: BotGroupMessage[] = []
  let images: readonly PendingNativeChatImage[] = []
  let roomError: ReturnType<typeof useMobileBotGroupRoomError>
  const changeImages = (next: (held: typeof images) => typeof images): void =>
    updateMobileNativeChatDraftInputs(draft.key, (held) => ({ ...held, images: next(held.images) }))
  let draft: ReturnType<typeof useMobileBotGroupDraft>
  let posting: ReturnType<typeof useMobileBotGroupSend>
  function Room() {
    draft = useMobileBotGroupDraft('host', group.id, roomId)
    images = useMobileNativeChatDraftInputs(draft.key, 'images')
    roomError = useMobileBotGroupRoomError()
    posting = useMobileBotGroupSend({
      client,
      group,
      threadId: roomId === group.id ? undefined : roomId,
      followUps: null,
      draft,
      photos: {
        images,
        clearSent: (sent) => changeImages((held) => held.filter(({ id }) => !sent.includes(id))),
        returnRefused: (sent) => changeImages((held) => [...held, ...sent])
      },
      messages: shown,
      apply: () => {},
      setError: roomError.setPostError,
      clearError: roomError.clearPostError
    })
    return null
  }
  let room: ReactTestRenderer | undefined
  await act(async () => {
    room = create(createElement(Room))
  })
  if (room) {
    mounted.push(room)
  }
  /** Puts the post that failed back in the box. */
  const putBack = () => {
    const post = posting.pending.at(-1)
    if (post?.failed) {
      posting.pendingActions.edit(post)
    }
  }
  return {
    unsent: () => posting.pending.map(({ text, failed }) => ({ text, failed })),
    send: (text: string, reply: 'answered' | 'lost') =>
      act(async () => {
        replyIsLost = reply === 'lost'
        draft.edit(text)
        await posting.send(text)
      }),
    sendAgain: () =>
      act(async () => {
        replyIsLost = false
        await posting.pendingActions.sendAgain(posting.pending[0]!)
      }),
    unmount: () => {
      resetDurableDraftRowsForTests()
      act(() => room?.unmount())
    },
    settled: () => loadMobileNativeChatDrafts('host', `bot-groups:${group.id}`),
    flush: () => flushMobileNativeChatDraftSave(draft.key),
    clearAndType: (text: string) =>
      act(async () => {
        draft.edit('')
        draft.edit(text)
      }),
    box: () => draft.text,
    photos: () => images.map(({ path }) => path),
    error: () => roomError.message,
    attach: (path: string) =>
      act(async () => changeImages((held) => [...held, { id: path, path, previewUri: path }])),
    detach: (path: string) =>
      act(async () => changeImages((held) => held.filter((image) => image.path !== path))),
    type: (text: string) => act(async () => draft.edit(text)),
    post: async (text: string, reply: 'answered' | 'lost' = 'answered') => {
      await act(async () => {
        replyIsLost = reply === 'lost'
        draft.edit(text)
        await posting.send(text)
      })
      act(putBack)
    },
    postWhileTyping: async (sentText: string, typedInFlight: string) => {
      const gate = Promise.withResolvers<void>()
      holdSend = gate.promise
      replyIsLost = true
      await act(async () => {
        draft.edit(sentText)
      })
      let pending!: Promise<boolean>
      await act(async () => {
        pending = posting.send(sentText)
      })
      await act(async () => {
        draft.edit(typedInFlight)
      })
      holdSend = null
      gate.resolve()
      await act(async () => {
        await pending
      })
      act(putBack)
    },
    showPosts: () =>
      act(async () => {
        shown = [...posts.values()]
        room?.update(createElement(Room))
      })
  }
}

it('gives the bots one post when its reply was lost and it is sent again', async () => {
  const posts = new Map<string, BotGroupMessage>()
  const texts = () => [...posts.values()].map(({ text }) => text)
  let room = await openRoom(posts)
  await room.post('cut release 2.4', 'lost')
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).toContain('cut release 2.4')
  )
  room.unmount()
  room = await openRoom(posts)
  expect(room.box()).toBe('cut release 2.4')
  await room.post('cut release 2.4')
  expect(texts()).toEqual(['cut release 2.4'])

  // Asked for again on purpose, it is a post of its own.
  await room.post('cut release 2.4', 'lost')
  expect(texts()).toEqual(['cut release 2.4', 'cut release 2.4'])
  await room.type(' cut release 2.4')
  await room.showPosts()
  expect(room.box()).toBe('')
  await room.post('cut release 2.4')
  expect(texts()).toHaveLength(3)

  await room.post('deploy staging', 'lost')
  await room.post('deploy production')
  expect(texts().slice(3)).toEqual(['deploy staging', 'deploy production'])
})

it('keeps an edited paragraph and its photo when the original post lands late', async () => {
  const posts = new Map<string, BotGroupMessage>()
  let room = await openRoom(posts)
  await room.attach('/tmp/shot.png')
  await room.post('cut release 2.4', 'lost')
  expect(room.box()).toBe('cut release 2.4')
  expect(room.photos()).toEqual(['/tmp/shot.png'])

  await room.type('before you ship\n\ncut release 2.4')
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).toContain('before you ship')
  )
  room.unmount()
  room = await openRoom(posts)
  await room.showPosts()
  expect(room.box()).toBe('before you ship\n\ncut release 2.4')
  expect(room.photos()).toEqual(['/tmp/shot.png'])
})

it('keeps words typed while a send was in flight when its returned suffix clears', async () => {
  const posts = new Map<string, BotGroupMessage>()
  const room = await openRoom(posts)
  await room.attach('/tmp/in-flight.png')
  await room.postWhileTyping('cut release 2.4', 'next step')
  expect(room.box()).toBe('next step\n\ncut release 2.4')
  expect(room.photos()).toEqual(['/tmp/in-flight.png'])
  await room.showPosts()
  expect(room.box()).toBe('next step')
  expect(room.photos()).toEqual([])
})

it('keeps a failed long post and its retry id across restart in fallback storage', async () => {
  const posts = new Map<string, BotGroupMessage>()
  const longPost = 'a'.repeat(9_000)
  let room = await openRoom(posts)
  await room.post(longPost, 'lost')
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(STORAGE_KEY)).toContain(longPost))
  room.unmount()
  room = await openRoom(posts)
  expect(room.box()).toBe(longPost)
  await room.post(longPost)
  expect(room.error()).toBeNull()
  expect(room.box()).toBe('')
  expect(posts.size).toBe(1)
})

it('keeps an earlier room retry id and a sibling thread draft in fallback storage', async () => {
  const posts = new Map<string, BotGroupMessage>()
  const mainDraft = 'm'.repeat(6_000)
  const threadDraft = 't'.repeat(6_000)
  let mainRoom = await openRoom(posts)
  await mainRoom.post(mainDraft, 'lost')
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(STORAGE_KEY)).toContain(mainDraft))
  mainRoom.unmount()

  let threadRoom = await openRoom(posts, 'thread-1')
  await threadRoom.type(threadDraft)
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).toContain(threadDraft)
  )
  threadRoom.unmount()

  mainRoom = await openRoom(posts)
  expect(mainRoom.box()).toBe(mainDraft)
  await mainRoom.post(mainDraft)
  expect(mainRoom.error()).toBeNull()
  expect(mainRoom.box()).toBe('')
  expect(posts.size).toBe(1)
  mainRoom.unmount()
  threadRoom = await openRoom(posts, 'thread-1')
  expect(threadRoom.box()).toBe(threadDraft)
})

it('keeps a restored 9,000-character failed post and an 8,000-character thread draft across restart in fallback storage, including Chinese text', async () => {
  const { default: zhLocale } = await import('../i18n/locales/zh.json')
  const collectStrings = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(collectStrings)
        : []
  const corpus = collectStrings(zhLocale).join(' ')
  const mainDraft = corpus.slice(0, 9_000)
  const threadDraft = corpus.slice(9_000, 17_000)
  expect(mainDraft.length).toBe(9_000)
  expect(threadDraft.length).toBe(8_000)

  const posts = new Map<string, BotGroupMessage>()
  let mainRoom = await openRoom(posts)
  await mainRoom.post(mainDraft, 'lost')
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(STORAGE_KEY)).not.toBeNull())
  mainRoom.unmount()

  const beforeThreadSave = await AsyncStorage.getItem(STORAGE_KEY)
  let threadRoom = await openRoom(posts, 'thread-1')
  await threadRoom.type(threadDraft)
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).not.toBe(beforeThreadSave)
  )
  const stored = await AsyncStorage.getItem(STORAGE_KEY)
  expect(stored).not.toBeNull()
  expect(stored!.startsWith('gz14:')).toBe(true)
  expect(stored!.length).toBeLessThanOrEqual(PAGE_STORAGE_MAX_VALUE_CHARS)
  threadRoom.unmount()

  mainRoom = await openRoom(posts)
  expect(mainRoom.box()).toBe(mainDraft)
  await mainRoom.post(mainDraft)
  expect(mainRoom.error()).toBeNull()
  expect(mainRoom.box()).toBe('')
  expect(posts.size).toBe(1)
  mainRoom.unmount()

  threadRoom = await openRoom(posts, 'thread-1')
  expect(threadRoom.box()).toBe(threadDraft)
})

it('keeps an already-saved thread draft and the earlier room draft when an expanded edit exceeds the fallback cap', async () => {
  const randomCjk = (seed: number, length: number): string => {
    let state = seed >>> 0
    const chars: string[] = []
    for (let index = 0; index < length; index += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      chars.push(String.fromCharCode(0x4e00 + (state % 20_000)))
    }
    return chars.join('')
  }
  const posts = new Map<string, BotGroupMessage>()
  // Saved thread (12k) is larger than expanded main (10k); each fits alone, together they exceed 16,384 chars even compressed.
  const threadDraft = randomCjk(1, 12_000)
  const expandedMainDraft = randomCjk(2, 10_000)

  let mainRoom = await openRoom(posts)
  await mainRoom.post('short main draft', 'lost')
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).toContain('short main draft')
  )
  mainRoom.unmount()

  const beforeThreadSave = await AsyncStorage.getItem(STORAGE_KEY)
  let threadRoom = await openRoom(posts, 'thread-1')
  await threadRoom.type(threadDraft)
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).not.toBe(beforeThreadSave)
  )
  threadRoom.unmount()

  mainRoom = await openRoom(posts)
  expect(mainRoom.box()).toBe('short main draft')
  // Retrying the saved failed post and failing again must not poison clear tracking before a later over-cap edit.
  await mainRoom.post('short main draft', 'lost')
  await mainRoom.settled()
  const writes = vi.spyOn(AsyncStorage, 'setItem')
  await mainRoom.type(expandedMainDraft)
  await vi.waitFor(() => expect(writes).toHaveBeenCalled())
  await mainRoom.settled()
  writes.mockRestore()
  expect(mainRoom.box()).toBe(expandedMainDraft)
  mainRoom.unmount()

  threadRoom = await openRoom(posts, 'thread-1')
  expect(threadRoom.box()).toBe(threadDraft)
  threadRoom.unmount()

  mainRoom = await openRoom(posts)
  expect(mainRoom.box()).toBe('short main draft')
  // Preserving the earlier draft keeps its retry id, so resending it still creates one post.
  await mainRoom.post('short main draft')
  expect(posts.size).toBe(1)
  expect(mainRoom.box()).toBe('')
  await mainRoom.settled()
  mainRoom.unmount()

  // Explicit sending removes the main draft instead of resurrecting it.
  mainRoom = await openRoom(posts)
  expect(mainRoom.box()).toBe('')

  // Explicit manual clearing also removes a saved draft, even when followed by an over-cap edit before the clear lands,
  // including when the over-cap text matches the previous omitted snapshot.
  const beforeNote = await AsyncStorage.getItem(STORAGE_KEY)
  await mainRoom.type('temporary note')
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(STORAGE_KEY)).not.toBe(beforeNote))
  await mainRoom.settled()
  await mainRoom.type(expandedMainDraft)
  await mainRoom.flush()
  // Clear and re-enter the exact same omitted over-cap text in the same turn so `latestSnapshot` is unchanged.
  await mainRoom.clearAndType(expandedMainDraft)
  await mainRoom.flush()
  mainRoom.unmount()

  mainRoom = await openRoom(posts)
  expect(mainRoom.box()).toBe('')
  mainRoom.unmount()

  threadRoom = await openRoom(posts, 'thread-1')
  expect(threadRoom.box()).toBe(threadDraft)
})

it('keeps prior saved text and photo when a failed post settles after attaching another photo and expanding past the cap', async () => {
  const randomCjk = (seed: number, length: number): string => {
    let state = seed >>> 0
    const chars: string[] = []
    for (let index = 0; index < length; index += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      chars.push(String.fromCharCode(0x4e00 + (state % 20_000)))
    }
    return chars.join('')
  }
  const posts = new Map<string, BotGroupMessage>()
  const threadDraft = randomCjk(3, 12_000)
  const expandedMainDraft = randomCjk(4, 10_000)

  let mainRoom = await openRoom(posts)
  await mainRoom.attach('/tmp/a.png')
  await mainRoom.post('short with photo', 'lost')
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).toContain('short with photo')
  )
  await mainRoom.settled()
  mainRoom.unmount()

  const beforeThreadSave = await AsyncStorage.getItem(STORAGE_KEY)
  const threadRoom = await openRoom(posts, 'thread-1')
  await threadRoom.type(threadDraft)
  await vi.waitFor(async () =>
    expect(await AsyncStorage.getItem(STORAGE_KEY)).not.toBe(beforeThreadSave)
  )
  await threadRoom.settled()
  threadRoom.unmount()

  mainRoom = await openRoom(posts)
  const writeGate = Promise.withResolvers<void>()
  const originalSetItem = AsyncStorage.setItem.bind(AsyncStorage)
  let heldOnce = false
  const writes = vi.spyOn(AsyncStorage, 'setItem').mockImplementation(async (key, value) => {
    if (!heldOnce) {
      heldOnce = true
      await writeGate.promise
    }
    return originalSetItem(key, value)
  })
  await mainRoom.attach('/tmp/b.png')
  await mainRoom.showPosts()
  await mainRoom.type(expandedMainDraft)
  writeGate.resolve()
  await mainRoom.flush()
  writes.mockRestore()
  mainRoom.unmount()

  mainRoom = await openRoom(posts)
  expect(mainRoom.box()).toBe('short with photo')
  expect(mainRoom.photos()).toEqual(['/tmp/a.png', '/tmp/b.png'])
})

it('reuses a legacy persisted unconfirmedPost retry id without double-posting', async () => {
  const legacyPostId = '550e8400-e29b-41d4-a716-446655440000'
  const posts = new Map<string, BotGroupMessage>([
    [
      legacyPostId,
      {
        id: legacyPostId,
        groupId: group.id,
        sequence: 1,
        author: { kind: 'owner' },
        text: 'legacy failed post',
        createdAt: 1,
        turns: []
      }
    ]
  ])
  await AsyncStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      chatDrafts: {
        [group.id]: {
          text: 'legacy failed post',
          skills: [],
          images: [{ path: '/tmp/legacy.png' }],
          files: [],
          inFlight: [],
          unconfirmedPost: {
            id: legacyPostId,
            text: 'legacy failed post',
            images: [{ path: '/tmp/legacy.png' }]
          }
        }
      }
    })
  )

  const room = await openRoom(posts)
  expect(room.box()).toBe('legacy failed post')
  expect(room.photos()).toEqual(['/tmp/legacy.png'])
  await room.post('legacy failed post')
  expect(room.error()).toBeNull()
  expect(room.box()).toBe('')
  expect(posts.size).toBe(1)
})

it('keeps a post that was not sent through a restart and sends it again as the same post', async () => {
  const posts = new Map<string, BotGroupMessage>()
  let room = await openRoom(posts)
  await room.attach('/tmp/shot.png')
  await room.send('cut release 2.4', 'lost')
  expect(room.unsent()).toEqual([{ text: 'cut release 2.4', failed: true }])
  expect(room.box()).toBe('')
  await room.type('and tell the docs team')
  await room.settled()
  await room.flush()
  room.unmount()

  room = await openRoom(posts)
  await vi.waitFor(() => expect(room.unsent()).toEqual([{ text: 'cut release 2.4', failed: true }]))
  expect(room.box()).toBe('and tell the docs team')
  expect(room.photos()).toEqual([])
  await room.sendAgain()
  expect(room.unsent()).toEqual([])
  expect([...posts.values()].map(({ text }) => text)).toEqual(['cut release 2.4'])
  await room.flush()
  room.unmount()

  room = await openRoom(posts)
  await room.settled()
  expect(room.unsent()).toEqual([])
})
