// Perf contract for PR #69103: fails if MobileNativeChatComposerMenu drops FlatList
// virtualization or its bounded initialNumToRender window, if regular bot rows re-subscribe
// to useNow/AppState, or if the nestedScrollEnabled ScrollView fallback drops its per-group
// bot cap or truncates Files rows.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

const counts = vi.hoisted(
  (): {
    botRowsMounted: number
    fileRowsMounted: number
    useNowCalls: number
    flatListMounts: number
    scrollViewMounts: number
    lastDataLength: number
    lastInitialNumToRender: number | undefined
  } => ({
    botRowsMounted: 0,
    fileRowsMounted: 0,
    useNowCalls: 0,
    flatListMounts: 0,
    scrollViewMounts: 0,
    lastDataLength: 0,
    lastInitialNumToRender: undefined
  })
)

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  StyleSheet: { hairlineWidth: 1, create: <T,>(styles: T) => styles },
  View: ({ children }: { children?: ReactNode }) => createElement('view', null, children),
  Text: ({ children }: { children?: ReactNode }) => createElement('text', null, children),
  Pressable: ({ children }: { children?: ReactNode }) => createElement('pressable', null, children),
  ScrollView: ({ children }: { children?: ReactNode }) => {
    counts.scrollViewMounts += 1
    return createElement('scroll-view', null, children)
  },
  FlatList: <T,>({
    data,
    renderItem,
    keyExtractor,
    initialNumToRender
  }: {
    data: readonly T[]
    renderItem: (info: { item: T; index: number }) => ReactNode
    keyExtractor?: (item: T, index: number) => string
    initialNumToRender?: number
  }) => {
    counts.flatListMounts += 1
    counts.lastDataLength = data.length
    counts.lastInitialNumToRender = initialNumToRender
    const limit = initialNumToRender ?? data.length
    return createElement(
      'flat-list',
      null,
      data
        .slice(0, limit)
        .map((item, index) =>
          createElement(
            'flat-list-cell',
            { key: keyExtractor ? keyExtractor(item, index) : String(index) },
            renderItem({ item, index })
          )
        )
    )
  }
}))

vi.mock('lucide-react-native', () => ({
  AtSign: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  FileText: () => {
    counts.fileRowsMounted += 1
    return null
  },
  Folder: () => null,
  Package: () => null,
  RotateCcw: () => null,
  Terminal: () => null
}))

vi.mock('../../../../bots/avatars/MobileBotAvatar', () => ({
  MobileBotAvatar: () => {
    counts.botRowsMounted += 1
    return null
  }
}))

vi.mock('../../../../bots/chat-tree/MobileBotChatLeading', () => ({
  ChatBadgedIcon: () => null
}))

vi.mock('../../../../hooks/use-now', () => ({
  useNow: () => {
    counts.useNowCalls += 1
    return 0
  }
}))

vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? ''
}))

vi.mock('../../../../theme/themed-styles', () => ({
  themedStyleSheet: <T,>(factory: (colors: Record<string, string>) => T) =>
    factory({
      composerBorder: '#ccc',
      chatPanel: '#fff',
      textSecondary: '#666',
      textPrimary: '#111',
      textMuted: '#888',
      translucentFill: '#eee'
    }),
  useThemedStyles: <T,>(styles: T) => styles
}))

vi.mock('../../../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({
    textSecondary: '#666',
    textMuted: '#888'
  })
}))

import { MobileNativeChatComposerMenu, type ComposerMenuRow } from './MobileNativeChatComposerMenu'

function makeMenuRows(botCount: number, fileCount = 0): ComposerMenuRow[] {
  const bots: ComposerMenuRow[] = Array.from({ length: botCount }, (_, index) => ({
    kind: 'bot' as const,
    id: `bot:host-1\0b${index}`,
    chats: true,
    section: index < 3 ? ('recent' as const) : ('bots' as const),
    bot: {
      key: `host-1\0b${index}`,
      id: `b${index}`,
      name: `Bot ${String(index + 1).padStart(4, '0')}`,
      avatar: { kind: 'text' as const, text: '🤖' },
      paused: false,
      own: false
    }
  }))
  const files: ComposerMenuRow[] = Array.from({ length: fileCount }, (_, index) => ({
    kind: 'file' as const,
    id: `file:src/file-${index}.ts`,
    path: `src/file-${index}.ts`
  }))
  return [...bots, ...files]
}

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  if (renderer) {
    act(() => renderer?.unmount())
    renderer = undefined
  }
})

describe('MobileNativeChatComposerMenu virtualization contract', () => {
  const measure = (botCount: number, fileCount: number, nestedScrollEnabled?: boolean) => {
    counts.botRowsMounted = 0
    counts.fileRowsMounted = 0
    counts.useNowCalls = 0
    counts.flatListMounts = 0
    counts.scrollViewMounts = 0
    counts.lastDataLength = 0
    counts.lastInitialNumToRender = undefined
    act(() => {
      renderer = create(
        createElement(MobileNativeChatComposerMenu, {
          rows: makeMenuRows(botCount, fileCount),
          onPick: () => {},
          nestedScrollEnabled
        })
      )
    })
    const snapshot = { ...counts }
    act(() => renderer?.unmount())
    renderer = undefined
    return snapshot
  }

  it('virtualizes with a bounded FlatList window at N=100 and 10N=1000 with zero useNow subscriptions', () => {
    const at100 = measure(100, 0)
    const at1000 = measure(1000, 0)

    expect(at100.flatListMounts).toBe(1)
    expect(at100.scrollViewMounts).toBe(0)
    expect(at100.lastDataLength).toBe(100)
    expect(at1000.lastDataLength).toBe(1000)
    expect(at100.lastInitialNumToRender).toBeGreaterThan(10)
    expect(at100.lastInitialNumToRender).toBeLessThanOrEqual(20)
    expect(at1000.lastInitialNumToRender).toBe(at100.lastInitialNumToRender)
    expect(at100.useNowCalls).toBe(0)
    expect(at1000.useNowCalls).toBe(0)
  })

  it('uses a per-group bounded ScrollView when nestedScrollEnabled is true while keeping Files reachable', () => {
    const at100 = measure(100, 2, true)
    const at1000 = measure(1000, 2, true)

    expect(at100.scrollViewMounts).toBe(1)
    expect(at100.flatListMounts).toBe(0)
    expect(at1000.scrollViewMounts).toBe(1)
    expect(at1000.flatListMounts).toBe(0)
    // 3 recent + 10 non-recent bots (MENU_ROWS_PER_GROUP), bounded identically at N and 10N.
    expect(at100.botRowsMounted).toBe(13)
    expect(at1000.botRowsMounted).toBe(13)
    expect(at100.fileRowsMounted).toBe(2)
    expect(at1000.fileRowsMounted).toBe(2)
    expect(at100.useNowCalls).toBe(0)
    expect(at1000.useNowCalls).toBe(0)
  })
})
