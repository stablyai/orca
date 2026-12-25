import AsyncStorage from '@react-native-async-storage/async-storage'
import type { ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMessage } from '../../../src/shared/bots/bot-group'
import { BotGroupSend } from '../../../src/shared/bots/groups/bot-group-command-schemas'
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

/** Opens the room on a page of its own, which knows only what the last one saved. */
async function openRoom(posts: Map<string, BotGroupMessage>) {
  vi.resetModules()
  const { createElement } = await import('react')
  const { act, create } = await import('react-test-renderer')
  const { useMobileBotGroupDraft } = await import('./use-mobile-bot-group-draft')
  const { useMobileBotGroupSend } = await import('./use-mobile-bot-group-send')
  const { updateMobileNativeChatDraftInputs, useMobileNativeChatDraftInputs } =
    await import('../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs')
  const { markRpcDeliveryUnknown } = await import('../transport/rpc/rpc-delivery-ambiguity')
  let replyIsLost = false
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
  const changeImages = (next: (held: typeof images) => typeof images): void =>
    updateMobileNativeChatDraftInputs(draft.key, (held) => ({ ...held, images: next(held.images) }))
  let draft: ReturnType<typeof useMobileBotGroupDraft>
  let send: ReturnType<typeof useMobileBotGroupSend>
  function Room() {
    draft = useMobileBotGroupDraft('host', group.id, group.id)
    images = useMobileNativeChatDraftInputs(draft.key, 'images')
    send = useMobileBotGroupSend({
      client,
      group,
      threadId: undefined,
      followUps: null,
      draft,
      photos: {
        images,
        clearSent: (sent) => changeImages((held) => held.filter(({ id }) => !sent.includes(id))),
        returnRefused: (sent) => changeImages((held) => [...held, ...sent])
      },
      messages: shown,
      apply: () => {},
      setError: () => {}
    })
    return null
  }
  let room: ReactTestRenderer | undefined
  await act(async () => {
    room = create(createElement(Room))
  })
  return {
    box: () => draft.text,
    photos: () => images.map(({ path }) => path),
    attach: (path: string) =>
      act(async () => changeImages((held) => [...held, { id: path, path, previewUri: path }])),
    detach: (path: string) =>
      act(async () => changeImages((held) => held.filter((image) => image.path !== path))),
    type: (text: string) => act(async () => draft.edit(text)),
    post: (text: string, reply: 'answered' | 'lost' = 'answered') =>
      act(async () => {
        replyIsLost = reply === 'lost'
        draft.edit(text)
        await send(text)
      }),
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
    expect(await AsyncStorage.getItem('orca:terminalDrafts:host:bot-groups%3Agroup-1')).toContain(
      'cut release 2.4'
    )
  )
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

it('takes a photo back out with its post only when the draft was not edited', async () => {
  const room = await openRoom(new Map())
  await room.attach('/uploads/header.png')
  await room.post('fix this', 'lost')
  await room.type('fix this header')
  await room.showPosts()
  expect([room.box(), room.photos()]).toEqual(['fix this header', ['/uploads/header.png']])

  await room.post('fix this header', 'lost')
  expect([room.box(), room.photos()]).toEqual(['fix this header', ['/uploads/header.png']])
  await room.showPosts()
  expect([room.box(), room.photos()]).toEqual(['', []])

  await room.attach('/uploads/wrong.png')
  await room.post('fix this', 'lost')
  await room.detach('/uploads/wrong.png')
  await room.attach('/uploads/right.png')
  await room.showPosts()
  expect([room.box(), room.photos()]).toEqual(['fix this', ['/uploads/right.png']])
})
