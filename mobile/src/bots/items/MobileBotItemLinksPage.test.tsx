import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { botItemLinksByImportance } from '../../../../src/shared/bots/bot-item-link-order'
import {
  botItemLinkSearch,
  botItemLinkSearchIndex
} from '../../../../src/shared/bots/bot-item-link-search'
import type { BotItemLinkView } from '../../../../src/shared/bots/bot-items'
import type { Translate } from '../../i18n/mobile-i18n'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { MobileBotWorkerRow } from '../MobileBotWorkerRow'
import { botItemLinkSearchWords } from './MobileBotItemLinkRow'
import { MobileBotItemLinksPage } from './MobileBotItemLinksPage'

vi.mock('react-native', () => {
  const React = require('react')
  const FlatList = ({
    data,
    renderItem,
    ListEmptyComponent
  }: {
    data: readonly unknown[]
    renderItem: (info: { item: unknown; index: number }) => unknown
    ListEmptyComponent?: unknown
  }) =>
    React.createElement(
      'FlatList',
      null,
      data.length > 0
        ? data.map((item, index) =>
            React.createElement(React.Fragment, { key: index }, renderItem({ item, index }))
          )
        : ListEmptyComponent
    )
  class AnimatedValue {
    interpolate() {
      return '0deg'
    }
    setValue() {}
  }
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      addEventListener: () => ({ remove: () => {} })
    },
    ActivityIndicator: 'ActivityIndicator',
    Animated: {
      Value: AnimatedValue,
      View: 'AnimatedView',
      loop: () => ({ start: () => {}, stop: () => {} }),
      timing: () => ({ start: () => {}, stop: () => {} })
    },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Easing: { linear: (v: number) => v },
    FlatList,
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    Linking: { openURL: () => Promise.resolve() },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
  }
})

vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronDown: 'ChevronDown',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  CircleCheck: 'CircleCheck',
  CircleDot: 'CircleDot',
  CircleX: 'CircleX',
  FileText: 'FileText',
  GitMerge: 'GitMerge',
  GitPullRequest: 'GitPullRequest',
  GitPullRequestClosed: 'GitPullRequestClosed',
  GitPullRequestDraft: 'GitPullRequestDraft',
  Hourglass: 'Hourglass',
  Link2: 'Link2',
  Search: 'Search',
  X: 'X'
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  if (tree) {
    const mounted = tree
    act(() => mounted.unmount())
    tree = null
  }
})

function interpolate(template: string, options: Parameters<Translate>[2]): string {
  if (!options) {
    return template
  }
  const values = new Map(Object.entries(options))
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
    String(values.get(name) ?? '')
  )
}

const englishT: Translate = (_key, fallback, options) => interpolate(fallback, options)

const germanMap: Record<string, string> = {
  'bots.items.link.serverPr': 'PR für Serverarbeit noch nicht angezeigt',
  'bots.items.link.automation': 'Automatisierung',
  'bots.items.link.automationOn': 'Weckt den Agenten für dieses Element',
  'bots.items.link.automationEnded': 'Beendet',
  'bots.items.link.pr': 'PR #{{number}}',
  'bots.items.link.open': 'Offen',
  'worktree.agentRowDisplay.working': 'Arbeitet',
  'worktree.agentRowDisplay.failed': 'Fehlgeschlagen',
  'worktree.agentRowDisplay.done': 'Erledigt',
  'bots.chats.statusUnknown': 'Status unbekannt'
}

const germanT: Translate = (key, fallback, options) =>
  interpolate(germanMap[key] ?? fallback, options)

const workerLink = (id: string, title: string): BotItemLinkView => ({
  kind: 'dispatch',
  ref: `ctx_${id}`,
  latest: `ctx_${id}`,
  title,
  state: 'completed',
  host: null,
  startedAt: 1_000,
  settledAt: 11_000,
  report: null,
  pr: null
})

describe('MobileBotItemLinksPage filter reset invariant', () => {
  it('resets stored filter to All when its kind disappears and stays on All when it returns', () => {
    const withFile = botItemLinksByImportance([
      workerLink('w1', 'Audit links'),
      { kind: 'file', ref: 'docs/plan.md' }
    ])
    const withoutFile = botItemLinksByImportance([workerLink('w1', 'Audit links')])
    const withNewFile = botItemLinksByImportance([
      workerLink('w1', 'Audit links'),
      { kind: 'file', ref: 'docs/new-plan.md' }
    ])

    const props = {
      bot: { id: 'bot_1', name: 'Atlas' },
      onOpenWorker: () => {},
      onOpenFile: () => {},
      onLongPress: () => {},
      onBack: () => {}
    }

    act(() => {
      tree = create(createElement(MobileBotItemLinksPage, { ...props, rows: withFile }))
    })

    const tabFor = (prefix: string): ReactTestInstance | undefined =>
      tree!.root
        .findAll((node) => node.props.accessibilityRole === 'tab')
        .find((node) => String(node.props.accessibilityLabel ?? '').startsWith(prefix))

    const filesTab = tabFor('Files')
    expect(filesTab).toBeDefined()
    act(() => {
      filesTab!.props.onPress()
    })
    expect(tabFor('Files')?.props.accessibilityState?.selected).toBe(true)

    // Last file disappears: selection resets to All.
    act(() => {
      tree!.update(createElement(MobileBotItemLinksPage, { ...props, rows: withoutFile }))
    })
    expect(tabFor('Files')).toBeUndefined()
    expect(tabFor('All')?.props.accessibilityState?.selected).toBe(true)

    // A file returns: stored selection stays on All instead of jumping back to Files.
    act(() => {
      tree!.update(createElement(MobileBotItemLinksPage, { ...props, rows: withNewFile }))
    })
    expect(tabFor('Files')?.props.accessibilityState?.selected).toBe(false)
    expect(tabFor('All')?.props.accessibilityState?.selected).toBe(true)
  })
})

describe('botItemLinkSearchWords fallback titles and automation status', () => {
  const rows = botItemLinksByImportance([
    { kind: 'pr', ref: 'server', pr: { shown: false, reason: 'server' } },
    { kind: 'automation', ref: 'a1', name: null, active: true },
    { kind: 'automation', ref: 'a2', name: 'Nightly watch', active: false }
  ])

  it('matches server PR fallback title, unnamed automation fallback, and status text in English', () => {
    const index = botItemLinkSearchIndex(rows, (row) => botItemLinkSearchWords(row, englishT))
    expect(botItemLinkSearch(index, 'server work yet', 'all').rows.map((r) => r.kind)).toEqual([
      'server-pr'
    ])
    expect(botItemLinkSearch(index, 'automation', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a1'
    ])
    expect(botItemLinkSearch(index, 'wake the agent', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a1'
    ])
    expect(botItemLinkSearch(index, 'ended', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a2'
    ])
  })

  it('matches localized fallback titles and automation status text in translated locales', () => {
    const index = botItemLinkSearchIndex(rows, (row) => botItemLinkSearchWords(row, germanT))
    expect(botItemLinkSearch(index, 'serverarbeit', 'all').rows.map((r) => r.kind)).toEqual([
      'server-pr'
    ])
    expect(botItemLinkSearch(index, 'automatisierung', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a1'
    ])
    expect(botItemLinkSearch(index, 'weckt den agenten', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a1'
    ])
    expect(botItemLinkSearch(index, 'beendet', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a2'
    ])
  })
})

describe('MobileBotWorkerRow accessibility labels', () => {
  const bot = { id: 'bot_1', name: 'Atlas' }
  const makeWorker = (overrides: Partial<BotChatTreeWorker>): BotChatTreeWorker => ({
    key: 'ctx_1',
    title: 'Audit mobile sync',
    state: 'done',
    startedAt: 1_000,
    settledAt: 16_000,
    dispatchId: 'ctx_1',
    ...overrides
  })

  const renderLabel = (worker: BotChatTreeWorker, onOpen?: () => void) => {
    act(() => {
      tree = create(
        createElement(MobileBotWorkerRow, {
          bot,
          worker,
          nested: false,
          onOpen
        })
      )
    })
    const node = tree!.root.find(
      (n) => typeof n.type === 'string' && typeof n.props.accessibilityLabel === 'string'
    )
    return {
      label: typeof node.props.accessibilityLabel === 'string' ? node.props.accessibilityLabel : '',
      accessible: typeof node.props.accessible === 'boolean' ? node.props.accessible : undefined,
      disabled:
        typeof node.props.accessibilityState?.disabled === 'boolean'
          ? node.props.accessibilityState.disabled
          : undefined
    }
  }

  it('announces state alongside visible title and duration for running, failed, and done workers', () => {
    const running = renderLabel(makeWorker({ state: 'running', settledAt: undefined }), () => {})
    expect(running.label).toContain('Audit mobile sync')
    expect(running.label).toContain('Working')

    const failed = renderLabel(makeWorker({ state: 'failed' }), () => {})
    expect(failed.label).toBe('Audit mobile sync, Failed, 15s')

    const done = renderLabel(
      makeWorker({ state: 'done', note: 'handed-over', branch: 'main' }),
      () => {}
    )
    expect(done.label).toBe('Audit mobile sync, Handed over · main, Done, 15s')
  })

  it('keeps existing unknown state and covers inactive and never-started rows', () => {
    const unknown = renderLabel(
      makeWorker({ state: 'unreachable', settledAt: undefined }),
      () => {}
    )
    expect(unknown.label).toBe('Audit mobile sync, Status unknown')

    const inactive = renderLabel(makeWorker({ state: 'done' }), undefined)
    expect(inactive.label).toBe('Audit mobile sync, Done, 15s')
    expect(inactive.accessible).toBe(true)
    expect(inactive.disabled).toBe(true)

    const neverStarted = renderLabel(
      makeWorker({ state: 'failed', settledAt: undefined, neverStarted: true }),
      undefined
    )
    expect(neverStarted.label).toBe('Audit mobile sync, Failed')
    expect(neverStarted.accessible).toBe(true)
    expect(neverStarted.disabled).toBe(true)
  })
})

describe('MobileSegmentedControl combined equal-share and 44pt target minimum', () => {
  const segments = [
    { value: 'all', label: 'Alle' },
    { value: 'workers', label: 'Agenten' },
    { value: 'prs', label: 'Pull-Requests' },
    { value: 'files', label: 'Dateien' }
  ] as const

  const tabMinWidthAtTrackWidth = (width: number): (number | undefined)[] => {
    act(() => {
      tree = create(
        createElement(MobileSegmentedControl, {
          segments,
          selected: 'all',
          onSelect: () => {},
          scrollWhenCrowded: true,
          tabs: true,
          largeTargets: true
        })
      )
    })
    const scrollView = tree!.root.find((node) => node.props.accessibilityRole === 'tablist')
    act(() => {
      scrollView.props.onLayout({ nativeEvent: { layout: { width } } })
    })
    const tabs = tree!.root.findAll((node) => node.props.accessibilityRole === 'tab')
    const minWidths = tabs.map((tab) => {
      const resolved: unknown = tab.props.style({ pressed: false })
      const styles: unknown[] = Array.isArray(resolved) ? resolved : []
      return styles.reduce<number | undefined>((acc, entry) => {
        if (
          typeof entry === 'object' &&
          entry !== null &&
          'minWidth' in entry &&
          typeof entry.minWidth === 'number'
        ) {
          return entry.minWidth
        }
        return acc
      }, undefined)
    })
    return minWidths
  }

  it('keeps the wider equal-share minimum on a wide track and enforces the 44pt floor on a narrow track', () => {
    // 366pt track with 3pt inset on each side -> floor(360 / 4) = 90pt (> 44pt).
    expect(tabMinWidthAtTrackWidth(366)).toEqual([90, 90, 90, 90])
    // 140pt narrow track -> floor(134 / 4) = 33pt, raised to the 44pt floor.
    expect(tabMinWidthAtTrackWidth(140)).toEqual([44, 44, 44, 44])
  })
})
