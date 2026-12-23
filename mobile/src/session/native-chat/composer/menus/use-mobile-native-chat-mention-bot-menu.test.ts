import { createElement, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotChatRow } from '../../../../../../src/shared/bots/bot-chat-row'
import type { ComposerAutocomplete } from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { ComposerMenuRow, MentionBotRow } from './MobileNativeChatComposerMenu'
import type { MentionBot, MentionBots } from './use-mobile-native-chat-mention-bots'

vi.mock('./MobileNativeChatComposerMenu', () => ({
  isMentionBotRow: (row: ComposerMenuRow) =>
    row.kind === 'bot' ||
    row.kind === 'bot-back' ||
    row.kind === 'bot-chat' ||
    row.kind === 'bot-chats-state'
}))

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
import { useMobileNativeChatComposerMenu } from './use-mobile-native-chat-composer-menu'
import { useMobileNativeChatMentionBotMenu } from './use-mobile-native-chat-mention-bot-menu'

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

  it('isolates openFileMenu and leading path prefixes from bot discovery while keeping @UI/UX and @Eng B mixed', () => {
    const opened = vi.fn()
    const onNeedFiles = vi.fn()
    const bots: MentionBots = {
      ...makeBots([makeBot('host-1', 'b1', 'UI/UX'), makeBot('host-1', 'b2', 'Eng Bot')]),
      opened
    }
    let menu!: ReturnType<typeof useMobileNativeChatComposerMenu>
    let setVal!: (next: string) => void
    function Composer() {
      const [value, setValue] = useState('')
      setVal = setValue
      menu = useMobileNativeChatComposerMenu({
        value,
        onChangeText: setValue,
        agent: 'claude',
        structuredCatalog: undefined,
        filePaths: ['src/app.ts', 'README.md'],
        mentionBots: bots,
        onNeedFiles,
        focusField: () => {}
      })
      return null
    }
    const type = (next: string) =>
      act(() => {
        setVal(next)
        menu.placeCaret(next.length)
      })
    const check = (open: boolean, kinds: string[]) => {
      expect(opened).toHaveBeenLastCalledWith(open)
      expect(menu.rows.map((r) => r.kind)).toEqual(kinds)
    }
    const openFirst = () => act(() => menu.openBotChats(menu.rows.find((r) => r.kind === 'bot')!))

    act(() => {
      renderer = create(createElement(Composer))
    })
    expect(opened).toHaveBeenLastCalledWith(false)

    // + -> Workspace file opens file-only mode; space closes; backspace does not revive file-only.
    act(() => menu.openFileMenu())
    expect(onNeedFiles).toHaveBeenLastCalledWith('')
    check(false, ['file', 'file'])
    type('@Eng')
    check(false, ['file', 'file'])
    type('@Eng ')
    check(false, [])
    type('@Eng')
    check(true, ['bot', 'file', 'file'])

    // Internal @ in same whitespace-free run (including CJK punctuation/char) stays file-only and closes on space.
    for (const tok of ['@Eng@B', '@Eng。@B', '@图@B']) {
      type('')
      act(() => menu.openFileMenu())
      type(tok)
      check(false, ['file', 'file'])
      type(`${tok} `)
      check(false, [])
      type(`${tok} ${tok === '@图@B' ? '图' : ''}@Eng`)
      check(true, ['bot', 'file', 'file'])
    }

    // `@UI/UX` stays mixed (bots + files), and spaced `@Eng B` matches Eng Bot.
    type('@Eng @UI/UX')
    check(true, ['bot', 'file', 'file'])
    type('@Eng B')
    check(true, ['bot'])

    // Leading path prefixes suppress bots; trailing space closes cleanly.
    for (const prefix of ['@/', '@./eng', '@../pkg', '@\\win']) {
      type(prefix)
      check(false, ['file', 'file'])
      type(`${prefix} `)
      check(false, [])
      expect(menu.submit()).toBe(false)
    }

    // Chat drill turns off bot discovery; bare `@` drill + `./eng` exits drill and closes on space.
    type('@Eng')
    expect(opened).toHaveBeenLastCalledWith(true)
    openFirst()
    expect(opened).toHaveBeenLastCalledWith(false)
    for (const steps of [['@./eng '], ['@./eng', '@./eng '], ['@./eng', '@']]) {
      type('@')
      openFirst()
      steps.forEach(type)
      const back = steps.at(-1) === '@'
      check(back, back ? ['bot', 'bot', 'file', 'file'] : [])
      expect(back || !menu.submit()).toBe(true)
    }
  })
})
