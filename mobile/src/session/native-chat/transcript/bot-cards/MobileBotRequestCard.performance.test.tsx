// Perf contract for STA-32752 (introduced by #77741): each MobileBotRequestCard subscribed to
// the entire host entry via useHostBotsEntry(hostKey), causing every mounted request card to
// re-render whenever any other bot on that host changed status, othersWork, or catalog fields.
// Reverting the narrow per-bot/status selection fails the unrelated-bot update render assertions.
import { QueryClient } from '@tanstack/react-query'
import { createElement, Profiler } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotRequestCard } from '../../../../../../src/shared/bots/requests/bot-request-card'
import { makeTestBot } from '../../../../../../src/shared/bots/bot.test-fixture'
import {
  publishHostBot,
  publishHostBotOthersWork,
  publishHostBots,
  publishHostBotStatuses
} from '../../../../bots/core/host-bot-store'
import { phoneBotSchema, type PhoneBot } from '../../../../bots/core/host-bots-operations'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileBotCardHostContext, type MobileBotCardHost } from './mobile-bot-card-host'
import { MobileBotRequestCard } from './MobileBotRequestCard'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => {} })
  },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  MobileNativeChatEventSheet: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? children : null
}))
vi.mock('../../../../bots/avatars/MobileBotAvatar', () => ({
  MobileBotAvatar: (props: Record<string, unknown>) =>
    createElement('View', { testID: 'mock-bot-avatar', ...props })
}))

const CARD_COUNT = 10

const makeBot = (
  id: string,
  name: string,
  avatar: string | null,
  extra?: Partial<{ paused: boolean }>
): PhoneBot =>
  phoneBotSchema.parse({
    ...makeTestBot({ id, name, avatar, folderWorkspaceId: `ws-${id}` }),
    ...extra
  })

const makeCard = (index: number, toBotId: string, toBotName: string): BotRequestCard => ({
  toBotId,
  toBotName,
  purpose: 'question',
  subject: `Check deploy #${index}`,
  messageId: `msg-${index}`
})

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

it('does not re-render request cards for bot-A when unrelated bot-B updates, while bot-A updates render', () => {
  const hostKey = 'paired-req-perf\nlocal'
  const otherHostKey = 'paired-req-other\nlocal'
  const client = createFakeRpcClient()
  const queryClient = new QueryClient()
  const botA = makeBot('bot-a', 'Deploy Bot', 'mascot:A1')
  const botB = makeBot('bot-b', 'Triage Bot', 'mascot:B1')
  const otherHostSameId = makeBot('bot-a', 'Foreign Bot', 'mascot:F1')

  publishHostBots(hostKey, { bots: [botA, botB], hideBotCreated: false })
  publishHostBots(otherHostKey, { bots: [otherHostSameId], hideBotCreated: false })

  const host: MobileBotCardHost = {
    client,
    hostKey,
    pairedHostId: 'paired-req-perf',
    hostLabel: 'Mac',
    openBotChat: () => {},
    openBotHome: () => {},
    editOffer: () => {}
  }

  let cardRenders = 0
  const cards = Array.from({ length: CARD_COUNT }, (_, i) => makeCard(i, botA.id, botA.name))

  act(() => {
    tree = create(
      createElement(
        MobileBotCardHostContext.Provider,
        { value: host },
        cards.map((card, i) =>
          createElement(
            Profiler,
            {
              key: `card-${i}`,
              id: `request-card-${i}`,
              onRender: () => {
                cardRenders += 1
              }
            },
            createElement(MobileBotRequestCard, {
              card,
              cardId: `card-${i}`,
              timestamp: 1_700_000_000_000,
              fontScale: 1
            })
          )
        )
      )
    )
  })

  expect(cardRenders).toBe(CARD_COUNT)
  cardRenders = 0

  // Unrelated bot-B status change on the same host
  act(() => {
    publishHostBotStatuses(hostKey, new Map([[botB.id, 'working']]))
  })
  expect(cardRenders).toBe(0)

  // Unrelated bot-B othersWork change on the same host
  act(() => {
    publishHostBotOthersWork(hostKey, {
      [botB.id]: {
        chatIds: ['chat-other'],
        paneKeys: [],
        dispatchIds: [],
        workspaces: [],
        automationIds: []
      }
    })
  })
  expect(cardRenders).toBe(0)

  // Unrelated bot-B catalog edit via publishHostBot
  act(() => {
    publishHostBot(hostKey, { ...botB, name: 'Triage Bot Renamed' }, queryClient)
  })
  expect(cardRenders).toBe(0)

  // Full host bot list refresh where bot-A's used fields are unchanged and bot-B changed
  act(() => {
    publishHostBots(hostKey, {
      bots: [
        makeBot('bot-a', 'Deploy Bot', 'mascot:A1'),
        makeBot('bot-b', 'Triage Bot Refreshed', 'mascot:B1', { paused: true })
      ],
      hideBotCreated: false
    })
  })
  expect(cardRenders).toBe(0)

  // Different host publishing bot/status with the same bot id must neither leak nor re-render
  act(() => {
    publishHostBotStatuses(otherHostKey, new Map([[otherHostSameId.id, 'working']]))
    publishHostBot(otherHostKey, { ...otherHostSameId, name: 'Foreign Renamed' }, queryClient)
  })
  expect(cardRenders).toBe(0)

  // Updating bot-A's own status must re-render all 10 cards and reread outcome
  const readsBeforeStatus = client.requests.length
  act(() => {
    publishHostBotStatuses(
      hostKey,
      new Map([
        [botA.id, 'working'],
        [botB.id, 'working']
      ])
    )
  })
  expect(cardRenders).toBe(CARD_COUNT)
  expect(client.requests.length).toBe(readsBeforeStatus + CARD_COUNT)

  // Updating bot-A's own display fields must re-render and reflect the new name/avatar
  cardRenders = 0
  act(() => {
    publishHostBot(hostKey, { ...botA, name: 'Deploy Bot v2', avatar: 'mascot:D1' }, queryClient)
  })
  expect(cardRenders).toBe(CARD_COUNT)
  const avatars = tree!.root.findAllByProps({ testID: 'mock-bot-avatar' })
  expect(avatars).toHaveLength(CARD_COUNT)
  expect(avatars[0]?.props.avatar).toEqual({ kind: 'mascot', id: 'D1' })
  expect(JSON.stringify(tree!.toJSON())).toContain('Deploy Bot v2')
})
