import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotChatRow } from '../../../../../../src/shared/bots/bot-chat-row'
import type { ComposerAutocomplete } from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { MentionBotRow } from './MobileNativeChatComposerMenu'
import type { MentionBot, MentionBots } from './use-mobile-native-chat-mention-bots'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, useColorScheme: () => 'dark' }))
vi.mock('../../../../bots/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('../../../../storage/mirrored-storage-keys', () => ({
  readMirroredKeyOrStore: vi.fn().mockResolvedValue(null),
  persistMirrored: vi.fn().mockResolvedValue(undefined),
  subscribeMirroredKey: () => () => {}
}))

vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? ''
}))

import {
  recordMobileNativeChatRecentMention,
  resetMobileNativeChatRecentMentionsForTests
} from './mobile-native-chat-recent-mentions'
import { useMobileNativeChatMentionBotMenu } from './use-mobile-native-chat-mention-bot-menu'
import { findMentionBotForPill } from '../field/MobileBotMentionPill.web'

type Mention = Extract<ComposerAutocomplete, { mode: 'mention' }>

const mentionOf = (query: string): Mention => ({
  mode: 'mention',
  query,
  triggerKey: '0'
})

function makeBot(hostKey: string, id: string, name: string, paused = false): MentionBot {
  return {
    key: `${hostKey}\0${id}`,
    id,
    name,
    avatar: { kind: 'text', text: '🤖' },
    paused,
    own: false
  }
}

function makeBots(
  bots: readonly MentionBot[],
  chatsByKey: ReadonlyMap<string, readonly BotChatRow[]> = new Map()
): MentionBots {
  return {
    bots,
    chatPicks: true,
    chats: (botKey) => {
      const chats = chatsByKey.get(botKey)
      return chats ? { status: 'ready', chats } : undefined
    },
    readChats: vi.fn(),
    opened: vi.fn()
  }
}

let renderer: ReactTestRenderer | undefined

function mountMenu(bots: MentionBots | undefined) {
  let api!: ReturnType<typeof useMobileNativeChatMentionBotMenu>
  function Probe({ value }: { value: MentionBots | undefined }) {
    api = useMobileNativeChatMentionBotMenu(value)
    return null
  }
  act(() => {
    renderer = create(createElement(Probe, { value: bots }))
  })
  return {
    api: () => api,
    update: (next: MentionBots | undefined) => {
      act(() => {
        renderer?.update(createElement(Probe, { value: next }))
      })
    }
  }
}

beforeEach(() => {
  resetMobileNativeChatRecentMentionsForTests()
})

afterEach(() => {
  if (renderer) {
    act(() => renderer?.unmount())
    renderer = undefined
  }
})

describe('useMobileNativeChatMentionBotMenu', () => {
  it('splits bare @ into Recent (up to 3) + Bots and collapses typed query into Bots', () => {
    const bots = makeBots([
      makeBot('host-1', 'b1', 'Alpha'),
      makeBot('host-1', 'b2', 'Bravo'),
      makeBot('host-1', 'b3', 'Charlie'),
      makeBot('host-1', 'b4', 'Delta'),
      makeBot('host-1', 'b5', 'Echo')
    ])

    act(() => {
      recordMobileNativeChatRecentMention('host-1\0b1')
      recordMobileNativeChatRecentMention('host-1\0b2')
      recordMobileNativeChatRecentMention('host-1\0b3')
      recordMobileNativeChatRecentMention('host-1\0b4')
    })

    const mounted = mountMenu(bots)
    const bareRows = mounted
      .api()
      .listed(mentionOf(''), ['README.md'])
      .filter((row): row is Extract<MentionBotRow, { kind: 'bot' }> => row.kind === 'bot')

    expect(bareRows.map((row) => [row.bot.name, row.section])).toEqual([
      ['Delta', 'recent'],
      ['Charlie', 'recent'],
      ['Bravo', 'recent'],
      ['Alpha', 'bots'],
      ['Echo', 'bots']
    ])

    const queryRows = mounted
      .api()
      .listed(mentionOf('d'), [])
      .filter((row): row is Extract<MentionBotRow, { kind: 'bot' }> => row.kind === 'bot')

    expect(queryRows.map((row) => [row.bot.name, row.section])).toEqual([['Delta', 'bots']])
  })

  it('uses composite hostKey+botId keys to avoid cross-host recency collisions', () => {
    act(() => {
      recordMobileNativeChatRecentMention('host-a\0shared-id')
    })

    const hostBBots = makeBots([
      makeBot('host-b', 'shared-id', 'Alpha'),
      makeBot('host-b', 'other', 'Beta')
    ])
    const mounted = mountMenu(hostBBots)
    const rows = mounted
      .api()
      .listed(mentionOf(''), [])
      .filter((row): row is Extract<MentionBotRow, { kind: 'bot' }> => row.kind === 'bot')

    expect(rows.map((row) => [row.id, row.section])).toEqual([
      ['bot:host-b\0shared-id', 'bots'],
      ['bot:host-b\0other', 'bots']
    ])
  })

  it('does not truncate bot lists past 10 rows', () => {
    const many = Array.from({ length: 14 }, (_, index) =>
      makeBot('host-1', `b${index + 1}`, `Bot ${String(index + 1).padStart(2, '0')}`)
    )
    const mounted = mountMenu(makeBots(many))
    const rows = mounted
      .api()
      .listed(mentionOf(''), [])
      .filter((row): row is Extract<MentionBotRow, { kind: 'bot' }> => row.kind === 'bot')

    expect(rows).toHaveLength(14)
  })

  it('records recency on direct bot pick, but not when opening or picking inside Chats drill', () => {
    const target = makeBot('host-1', 'b2', 'Bravo')
    const other = makeBot('host-1', 'b1', 'Alpha')
    const chat: BotChatRow = {
      id: 'chat-1',
      title: 'Release triage',
      home: false,
      lastActivityAt: 100,
      lastAsked: null,
      lastSaid: null,
      self: false,
      closed: false
    }
    const bots = makeBots([other, target], new Map([[target.key, [chat]]]))
    const mounted = mountMenu(bots)

    const initialRows = mounted
      .api()
      .listed(mentionOf(''), [])
      .filter((row): row is Extract<MentionBotRow, { kind: 'bot' }> => row.kind === 'bot')
    const bravoRow = initialRows.find((row) => row.bot.id === 'b2')!

    // Enter Chats › drill and pick a chat: must NOT record recency.
    act(() => {
      mounted.api().openChats(bravoRow, mentionOf(''))
    })
    const drillRows = mounted.api().listed(mentionOf(''), [])
    const chatRow = drillRows.find(
      (row): row is Extract<MentionBotRow, { kind: 'bot-chat' }> => row.kind === 'bot-chat'
    )!
    let token: string | null = null
    act(() => {
      token = mounted.api().pick(chatRow, mentionOf(''))
    })
    expect(token).toBe('[Bot: Bravo](bot-chat:b2/chat-1)')

    const afterChatPick = mounted
      .api()
      .listed(mentionOf(''), [])
      .filter((row): row is Extract<MentionBotRow, { kind: 'bot' }> => row.kind === 'bot')
    expect(afterChatPick.every((row) => row.section === 'bots')).toBe(true)

    // Direct bot pick: MUST record recency.
    act(() => {
      token = mounted.api().pick(bravoRow, mentionOf(''))
    })
    expect(token).toBe('[Bot: Bravo](bot:b2)')

    const afterDirectPick = mounted
      .api()
      .listed(mentionOf(''), [])
      .filter((row): row is Extract<MentionBotRow, { kind: 'bot' }> => row.kind === 'bot')
    expect(afterDirectPick.map((row) => [row.bot.name, row.section])).toEqual([
      ['Bravo', 'recent'],
      ['Alpha', 'bots']
    ])
  })

  it('keeps same bot.id across hosts distinct, restricts Chats to active host, and emits server/client tokens', () => {
    const local = makeBot('mac\nlocal', 'shared', 'Devex')
    const srv: MentionBot = {
      ...makeBot('mac\nruntime:cloud', 'shared', 'Devex'),
      server: 'cloud',
      hostLabel: 'Cloud'
    }
    const cli: MentionBot = {
      ...makeBot('other\nlocal', 'shared', 'Devex'),
      client: 'i-mac',
      hostLabel: 'Mac'
    }
    const bots = makeBots([local, srv, cli])
    const mounted = mountMenu(bots)
    const rows = mounted
      .api()
      .listed(mentionOf(''), [])
      .filter((r): r is Extract<MentionBotRow, { kind: 'bot' }> => r.kind === 'bot')
    expect(rows.map((r) => [r.bot.key, r.chats])).toEqual([
      ['mac\nlocal\0shared', true],
      ['mac\nruntime:cloud\0shared', false],
      ['other\nlocal\0shared', false]
    ])
    act(() => mounted.api().openChats(rows[1]!, mentionOf('')))
    expect(bots.readChats).not.toHaveBeenCalled()
    let tokens: (string | null)[] = []
    act(() => {
      tokens = rows.map((r) => mounted.api().pick(r, mentionOf('')))
    })
    expect(tokens).toEqual([
      '[Bot: Devex](bot:shared)',
      '[Bot: Devex](bot:shared@cloud)',
      '[Bot: Devex](bot:shared@client:i-mac)'
    ])
    mounted.update(makeBots([local]))
    let stale: string | null = 'x'
    act(() => {
      stale = mounted.api().pick(rows[1]!, mentionOf(''))
    })
    expect(stale).toBeNull()

    // Pill lookup scopes by (server, client, id): missing local bot never borrows remote state.
    const pausedSrv: MentionBot = { ...srv, name: 'Backup', paused: true }
    const cliBot: MentionBot = { ...cli, name: 'MacBot' }
    expect(
      findMentionBotForPill([pausedSrv, cliBot], { id: 'shared', name: 'Local' })
    ).toBeUndefined()
    expect(
      findMentionBotForPill([local, pausedSrv, cliBot], { id: 'shared', name: 'Local' })?.key
    ).toBe(local.key)
    expect(
      findMentionBotForPill([local, pausedSrv, cliBot], {
        id: 'shared',
        name: 'Old',
        server: 'cloud'
      })?.name
    ).toBe('Backup')
    expect(
      findMentionBotForPill([local, pausedSrv, cliBot], {
        id: 'shared',
        name: 'Old',
        client: 'i-mac'
      })?.name
    ).toBe('MacBot')
  })
})
