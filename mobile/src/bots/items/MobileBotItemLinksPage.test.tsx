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
import type { WorkerDockEntry } from '../../../../src/shared/orchestration/dock/worker-dock'
import type { Translate } from '../../i18n/mobile-i18n'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import type { MobileWorkerApproval } from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import { MobileNativeChatWorkerDock } from '../../session/native-chat/input/tasks/MobileNativeChatWorkerDock'
import { MobileBotWorkerRow } from '../MobileBotWorkerRow'
import { useMobileBotItemLinks } from './MobileBotItemLinks'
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
    Keyboard: { dismiss: () => {} },
    // Paper rows and buttons draw their pressed look from a function child.
    Pressable: ({ children, ...props }: { children?: unknown }) =>
      React.createElement(
        'Pressable',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      ),
    ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    Linking: { openURL: () => Promise.resolve() },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
  }
})

vi.mock('react-native-css/components/ActivityIndicator', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ActivityIndicator: reactNative.ActivityIndicator ?? 'ActivityIndicator' }
})
vi.mock('react-native-css/components/Image', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Image: reactNative.Image ?? 'Image' }
})
vi.mock('react-native-css/components/KeyboardAvoidingView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { KeyboardAvoidingView: reactNative.KeyboardAvoidingView ?? 'KeyboardAvoidingView' }
})
vi.mock('react-native-css/components/Pressable', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Pressable: reactNative.Pressable ?? 'Pressable' }
})
vi.mock('react-native-css/components/ScrollView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ScrollView: reactNative.ScrollView ?? 'ScrollView' }
})
vi.mock('react-native-css/components/Text', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Text: reactNative.Text ?? 'Text' }
})
vi.mock('react-native-css/components/TextInput', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { TextInput: reactNative.TextInput ?? 'TextInput' }
})
vi.mock('react-native-css/components/View', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { View: reactNative.View ?? 'View' }
})
vi.mock('react-native-css', () => ({ styled: (component: unknown) => component }))

vi.mock('../../components/bottom-drawer/BottomDrawer', () => {
  const React = require('react')
  return {
    BottomDrawer: ({ visible, children }: { visible: boolean; children?: unknown }) =>
      visible ? React.createElement('BottomDrawer', null, children) : null,
    OptionPager: ({ main, page }: { main: unknown; page: unknown }) =>
      React.createElement('OptionPager', null, main, page),
    useOptionPager: () => ({
      page: null,
      open: () => {},
      close: () => {}
    })
  }
})

vi.mock('../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: () => null
}))

vi.mock('../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: () => Promise.resolve() })
}))

vi.mock('../../navigation/use-back-claim', () => ({
  useBackClaim: () => {}
}))

vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'View',
  cssTransition: () => ({})
}))

vi.mock('../../session/native-chat/input/prompts/MobileNativeChatWorkerApproval', () => ({
  dispatchOpener: () => null
}))

vi.mock('../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: () => null
}))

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
  MessageCircleQuestion: 'MessageCircleQuestion',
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
  'bots.items.link.automationOn': 'Weckt den Agenten für diesen Eintrag',
  'bots.items.link.watchingPr': 'Beobachtet PR #{{number}}',
  'bots.items.link.pr': 'PR #{{number}}',
  'bots.items.link.open': 'Offen',
  'worktree.agentRowDisplay.working': 'In Arbeit',
  'worktree.agentRowDisplay.failed': 'Fehlgeschlagen',
  'worktree.agentRowDisplay.done': 'Erledigt',
  'bots.chats.statusUnknown': 'Status unbekannt',
  'bots.chats.untitledWorker': 'Mitarbeiter'
}

const germanT: Translate = (key, fallback, options) =>
  interpolate(germanMap[key] ?? fallback, options)

const workerLink = (id: string, title: string): Extract<BotItemLinkView, { kind: 'dispatch' }> => ({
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
    {
      kind: 'automation',
      ref: 'watch',
      name: 'PR stablyai/orca#48061',
      on: [{ source: 'github', event: 'ci_finished', subject: 'stablyai/orca#48061' }],
      active: true
    },
    workerLink('empty', ''),
    workerLink('named', 'Audit search'),
    { ...workerLink('ref_only', ''), title: null, ref: 'ctx_ref_only', latest: 'ctx_ref_only' }
  ])

  it('matches server PR fallback title, unnamed automation fallback, displayed PR-watch label, empty worker title fallback, and status text in English', () => {
    const index = botItemLinkSearchIndex(rows, (row) => botItemLinkSearchWords(row, englishT))
    expect(botItemLinkSearch(index, 'server work yet', 'all').rows.map((r) => r.kind)).toEqual([
      'server-pr'
    ])
    expect(botItemLinkSearch(index, 'automation', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a1'
    ])
    expect(botItemLinkSearch(index, 'watching', 'all').rows.map((r) => r.key)).toEqual([
      'automation:watch'
    ])
    expect(botItemLinkSearch(index, 'wake the agent', 'all').rows.map((r) => r.key)).toEqual([
      'automation:watch',
      'automation:a1'
    ])
    // Only the empty-title worker matches the fallback title; titled and ref-titled workers do not.
    expect(botItemLinkSearch(index, 'worker', 'all').rows.map((r) => r.key)).toEqual([
      'dispatch:ctx_empty'
    ])
    expect(botItemLinkSearch(index, 'ctx_ref_only', 'all').rows.map((r) => r.key)).toEqual([
      'dispatch:ctx_ref_only'
    ])
  })

  it('matches localized fallback titles, PR-watch label, and automation status text in translated locales', () => {
    const index = botItemLinkSearchIndex(rows, (row) => botItemLinkSearchWords(row, germanT))
    expect(botItemLinkSearch(index, 'serverarbeit', 'all').rows.map((r) => r.kind)).toEqual([
      'server-pr'
    ])
    expect(botItemLinkSearch(index, 'automatisierung', 'all').rows.map((r) => r.key)).toEqual([
      'automation:a1'
    ])
    expect(botItemLinkSearch(index, 'beobachtet', 'all').rows.map((r) => r.key)).toEqual([
      'automation:watch'
    ])
    expect(botItemLinkSearch(index, 'weckt den agenten', 'all').rows.map((r) => r.key)).toEqual([
      'automation:watch',
      'automation:a1'
    ])
    expect(botItemLinkSearch(index, 'mitarbeiter', 'all').rows.map((r) => r.key)).toEqual([
      'dispatch:ctx_empty'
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
    const tabs = tree!.root.findAll(
      (node) => typeof node.type === 'string' && node.props.accessibilityRole === 'tab'
    )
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

describe('worker accessibility labels across native chat dock and both Links surfaces', () => {
  const dockEntry = (
    id: string,
    title: string,
    state: WorkerDockEntry['state'],
    reason: string | null = null
  ): WorkerDockEntry => ({
    kind: 'worker',
    id,
    dispatchId: id,
    source: 'local',
    name: title,
    title,
    agent: 'codex',
    model: null,
    state,
    startedAt: 1_000,
    changedAt: 16_000,
    reason,
    settlement: null,
    resultId: null,
    stoppable: false,
    ownerActionsAvailable: true
  })

  const approvalFor = (dispatchId: string, question: string): MobileWorkerApproval => ({
    at: '2026-11-28T10:00:00.000Z',
    approval: {
      v: 1,
      approvalId: `appr_${dispatchId}`,
      state: 'open',
      worker: { handle: dispatchId, dispatchId, taskId: `task_${dispatchId}` },
      summary: { title: question, detail: null, reason: null },
      allowedActions: ['allow', 'deny']
    },
    worker: {
      partyKey: dispatchId,
      role: 'worker',
      label: dispatchId,
      agentKind: 'codex',
      status: 'needs-you'
    }
  })

  const rowLabels = (root: ReactTestInstance): string[] =>
    root
      .findAll(
        (node) => typeof node.type === 'string' && typeof node.props.accessibilityLabel === 'string'
      )
      .map((node) =>
        typeof node.props.accessibilityLabel === 'string' ? node.props.accessibilityLabel : ''
      )

  it('announces precise dock state once and preserves questions and failure reasons', () => {
    const rows: WorkerDockEntry[] = [
      dockEntry('w_idle', 'Worker idle', 'idle'),
      dockEntry('w_fail', 'Worker failed', 'failed'),
      dockEntry('w_reason', 'Worker reason', 'failed', 'Exit code 1'),
      dockEntry('w_unexp', 'Worker unexpected', 'unexpected'),
      dockEntry('w_sig', 'Worker signal', 'unexpected', 'Killed by signal'),
      dockEntry('w_wait', 'Worker waiting', 'waiting'),
      dockEntry('w_run', 'Worker running', 'running'),
      dockEntry('w_ask', 'Worker approval', 'running')
    ]
    const approvals = [approvalFor('w_ask', 'Run shell command?')]

    act(() => {
      tree = create(createElement(MobileNativeChatWorkerDock, { rows, approvals }))
    })
    const stripButton = tree!.root.find((node) => node.props.accessibilityRole === 'button')
    act(() => {
      stripButton.props.onPress()
    })

    const labels = rowLabels(tree!.root)
    for (const badge of ['idle', 'coordinator', 'working']) {
      expect(tree!.root.findAllByProps({ testID: `event-badge-${badge}` }).length).toBeGreaterThan(
        0
      )
    }
    expect(labels).toContain('Worker idle, Idle, 15s')
    expect(labels.some((l) => l.includes('Idle, Done'))).toBe(false)
    expect(labels).toContain('Worker failed, Failed, 15s')
    expect(labels.some((l) => l.includes('Failed, Failed'))).toBe(false)
    expect(labels).toContain('Worker reason, Exit code 1, Failed, 15s')
    expect(labels).toContain('Worker unexpected, Stopped unexpectedly, 15s')
    expect(labels.some((l) => l.includes('Stopped unexpectedly, Failed'))).toBe(false)
    expect(labels).toContain('Worker signal, Killed by signal, Stopped unexpectedly, 15s')
    expect(labels.some((l) => l.startsWith('Worker waiting, Waiting on coordinator,'))).toBe(true)
    expect(labels.some((l) => l.includes('Waiting on coordinator, Working'))).toBe(false)
    expect(
      labels.some(
        (l) => l.startsWith('Worker running, Working,') || l === 'Worker running, Working'
      )
    ).toBe(true)
    expect(labels).toContain('Worker approval, Run shell command?, Needs you')
  })

  it('announces worker states on both the item page preview and the Links page', () => {
    const links: BotItemLinkView[] = [
      { ...workerLink('run', 'Sync queue'), state: 'working', settledAt: null },
      { ...workerLink('fail', 'Build bundle'), state: 'failed' },
      { ...workerLink('done', 'Audit copy'), state: 'completed' }
    ]
    const bot = { id: 'bot_1', name: 'Atlas' }
    const PreviewHost = () => {
      const { section } = useMobileBotItemLinks({
        bot,
        links,
        onOpenWorker: () => {},
        onOpenFile: () => {}
      })
      return createElement('View', null, section)
    }

    act(() => {
      tree = create(createElement(PreviewHost))
    })
    const previewLabels = rowLabels(tree!.root)
    expect(previewLabels.some((l) => l.includes('Sync queue') && l.includes('Working'))).toBe(true)
    expect(previewLabels).toContain('Build bundle, Failed, 10s')
    expect(previewLabels).toContain('Audit copy, Done, 10s')

    const rows = botItemLinksByImportance(links)
    act(() => {
      tree!.update(
        createElement(MobileBotItemLinksPage, {
          bot,
          rows,
          onOpenWorker: () => {},
          onOpenFile: () => {},
          onLongPress: () => {},
          onBack: () => {}
        })
      )
    })
    const pageLabels = rowLabels(tree!.root)
    expect(pageLabels.some((l) => l.includes('Sync queue') && l.includes('Working'))).toBe(true)
    expect(pageLabels).toContain('Build bundle, Failed, 10s')
    expect(pageLabels).toContain('Audit copy, Done, 10s')
  })
})
