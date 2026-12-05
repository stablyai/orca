import { createElement, useMemo, useState } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { FilterState, Worktree } from '../../worktree/workspace-list/workspace-list-types'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1, flatten: (x: unknown) => x },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../i18n/use-mobile-translation', () => {
  const t = (_key: string, fallback: string, values?: Record<string, unknown>) =>
    Object.entries(values ?? {}).reduce(
      (acc, [k, v]) => acc.replaceAll(`{{${k}}}`, String(v)),
      fallback
    )
  return { useMobileTranslation: () => t }
})

const { AccessibilityInfo } = await import('react-native')
const { DefaultBranchNoticeRow } = await import('./DefaultBranchNoticeRow')
const { WORKTREE_ROW_LAYOUT } =
  await import('../../worktree/row-presentation/worktree-list-row-layout')
const { buildMobileWorkspacePlan } =
  await import('../../worktree/workspace-list/workspace-list-sections')
const { DEFAULT_BRANCH_SHOWN_MS, useDefaultBranchNotice } = await import('./default-branch-notice')

const t = (_key: string, fallback: string) => fallback
const LONG_BRANCH = 'release/2026-12-hotfix-default-branch-xyz'

function row(id: string, repoId: string, branch: string, extra: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId: id,
    repoId,
    repo: repoId,
    branch,
    displayName: id,
    path: `/${id}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    isMainWorktree: false,
    hasHostSidebarActivity: true,
    ...extra
  }
}

const main = (id: string, repoId: string, extra: Partial<Worktree> = {}) =>
  row(id, repoId, 'main', { isMainWorktree: true, ...extra })

function planFor(rows: Worktree[], filters: FilterState) {
  return buildMobileWorkspacePlan(t, rows, 'recent', filters, '', 'repo', new Set())
}

function listedIds(rows: Worktree[], filters: FilterState): string[] {
  return planFor(rows, filters)
    .render(new Set())
    .flatMap((section) => section.data.map((item) => item.row.worktreeId))
}

const HIDE: FilterState = { ...NO_WORKSPACE_ROW_FILTERS, hideDefaultBranchWorkspace: true }

describe('which rows the notice names', () => {
  it('is exactly what the list drops: a filtered-only sibling keeps main listed', () => {
    const rows = [
      main('orca-main', 'orca'),
      row('orca-feature', 'orca', 'feature'),
      main('docs-main', 'docs'),
      // Hidden by the sleeping filter, so docs' main is the project's only listed row.
      row('docs-sleeping', 'docs', 'old', { hasHostSidebarActivity: false })
    ]
    const filters = { ...HIDE, hideSleepingWorkspaces: true }
    const hidden = planFor(rows, filters).hiddenDefaultBranchRows()
    expect(hidden.map((w) => w.worktreeId)).toEqual(['orca-main'])
    const shownWithout = listedIds(rows, { ...filters, hideDefaultBranchWorkspace: false })
    const shownWith = new Set(listedIds(rows, filters))
    expect(shownWithout.filter((id) => !shownWith.has(id))).toEqual(['orca-main'])
  })

  it('treats each host copy of a project apart', () => {
    const rows = [
      main('local-main', 'orca'),
      row('local-feature', 'orca', 'feature'),
      // The remote copy lists main alone, so it stays.
      main('remote-main', 'orca', { hostId: 'runtime:remote' })
    ]
    const hidden = planFor(rows, HIDE).hiddenDefaultBranchRows()
    expect(hidden.map((w) => w.worktreeId)).toEqual(['local-main'])
    expect(listedIds(rows, HIDE)).toContain('remote-main')
  })

  it('names nothing while the setting is off', () => {
    const rows = [main('orca-main', 'orca'), row('orca-feature', 'orca', 'feature')]
    expect(planFor(rows, NO_WORKSPACE_ROW_FILTERS).hiddenDefaultBranchRows()).toEqual([])
  })
})

type HarnessProps = {
  rows: Worktree[]
  hide: boolean
  seen: boolean | null
  connected?: boolean
}

const writes: { hidden: boolean[]; seen: number } = { hidden: [], seen: 0 }
let latest: ReturnType<typeof useDefaultBranchNotice> | null = null

function Harness({ rows, hide, seen: initialSeen, connected = true }: HarnessProps) {
  const [filters, setFilters] = useState<FilterState>({
    ...NO_WORKSPACE_ROW_FILTERS,
    hideDefaultBranchWorkspace: hide
  })
  const [seen, setSeen] = useState(initialSeen)
  const plan = useMemo(() => planFor(rows, filters), [rows, filters])
  const notice = useDefaultBranchNotice({
    connected,
    view: { filters, defaultBranchNoticeSeen: seen },
    hiddenDefaultBranchRows: plan.hiddenDefaultBranchRows,
    setHidden: (hidden) => {
      writes.hidden.push(hidden)
      setFilters((f) => ({ ...f, hideDefaultBranchWorkspace: hidden }))
    },
    markSeen: () => {
      writes.seen += 1
      setSeen(true)
    }
  })
  latest = notice
  return notice ? createElement(DefaultBranchNoticeRow, { notice }) : null
}

const ROWS = [
  main('orca-main', 'orca'),
  row('orca-feature', 'orca', 'feature'),
  row('docs-a', 'docs', 'a')
]

let renderer: ReactTestRenderer | null = null
function mount(props: HarnessProps): ReactTestRenderer {
  act(() => {
    renderer = create(createElement(Harness, props))
  })
  return renderer!
}

// The mocked host components are plain strings.
const typeOf = (node: ReactTestInstance): unknown => node.type

function texts(r: ReactTestRenderer): string {
  return r.root
    .findAll((node) => typeOf(node) === 'Text')
    .map((node) => node.children.filter((c) => typeof c === 'string').join(''))
    .join('')
}

function pressable(r: ReactTestRenderer, label: string): ReactTestInstance {
  return r.root.find(
    (node) =>
      typeOf(node) === 'Pressable' &&
      (node.props.accessibilityLabel === label ||
        node.findAll((c) => c.children.includes(label)).length > 0)
  )
}

function maybePressable(r: ReactTestRenderer, label: string): ReactTestInstance | null {
  try {
    return pressable(r, label)
  } catch {
    return null
  }
}

const flat = (node: ReactTestInstance) => Object.assign({}, ...[node.props.style].flat())
const pressStyle = (node: ReactTestInstance) =>
  Object.assign({}, ...[node.props.style({ pressed: false })].flat())

describe('the default-branch row under the host header', () => {
  beforeEach(() => {
    writes.hidden = []
    writes.seen = 0
    latest = null
    vi.mocked(AccessibilityInfo.announceForAccessibility).mockClear()
  })
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    vi.useRealTimers()
  })

  it('shows "main hidden" on the list\'s text rail with a 44 pt Show and X while hidden and unseen', () => {
    const r = mount({ rows: ROWS, hide: true, seen: false })
    expect(texts(r)).toBe('mainhiddenShow')
    const rowNode = r.root.find((node) => node.props.testID === 'default-branch-notice')
    expect(flat(rowNode).paddingLeft).toBe(WORKTREE_ROW_LAYOUT.textInset)
    const show = pressStyle(pressable(r, 'Show'))
    const dismiss = pressStyle(pressable(r, 'Dismiss'))
    expect(show.height).toBeGreaterThanOrEqual(44)
    expect([dismiss.width, dismiss.height]).toEqual([44, 44])
    expect(dismiss.marginLeft).toBeGreaterThanOrEqual(4)
  })

  it('stays away when the setting is off, the notice is seen, the host cannot share it, or offline', () => {
    for (const props of [
      { hide: false, seen: false },
      { hide: true, seen: true },
      { hide: true, seen: null },
      { hide: true, seen: false, connected: false }
    ]) {
      const r = mount({ rows: ROWS, ...props })
      expect(texts(r)).toBe('')
      expect(latest).toBeNull()
      act(() => r.unmount())
    }
  })

  it('dismisses for good: the X marks the shared notice seen', () => {
    const r = mount({ rows: ROWS, hide: true, seen: false })
    act(() => pressable(r, 'Dismiss').props.onPress())
    expect(writes.seen).toBe(1)
    expect(writes.hidden).toEqual([])
    expect(latest).toBeNull()
    expect(texts(r)).toBe('')
  })

  it('Show lifts the hide and reads "Showing main" on the same button as Undo, which hides again', () => {
    const r = mount({ rows: ROWS, hide: true, seen: false })
    const show = pressable(r, 'Show')
    act(() => show.props.onPress())
    expect(writes.hidden).toEqual([false])
    expect(writes.seen).toBe(1)
    expect(texts(r)).toBe('ShowingmainUndo')
    expect(maybePressable(r, 'Dismiss')).toBeNull()
    // The same element, so focus moves with the words from Show to Undo and back.
    expect(pressable(r, 'Undo')).toBe(show)
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenLastCalledWith(
      'Showing main. Undo'
    )
    act(() => pressable(r, 'Undo').props.onPress())
    expect(writes.hidden).toEqual([false, true])
    expect(texts(r)).toBe('mainhiddenShow')
    expect(pressable(r, 'Show')).toBe(show)
  })

  it('clears the confirmation itself once main is listed', () => {
    vi.useFakeTimers()
    const r = mount({ rows: ROWS, hide: true, seen: false })
    act(() => pressable(r, 'Show').props.onPress())
    act(() => {
      vi.advanceTimersByTime(DEFAULT_BRANCH_SHOWN_MS - 1)
    })
    expect(texts(r)).toBe('ShowingmainUndo')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(latest).toBeNull()
  })

  it('clips a long branch name and never "hidden"', () => {
    const rows = [row('orca-main', 'orca', LONG_BRANCH, { isMainWorktree: true }), ROWS[1]]
    const r = mount({ rows, hide: true, seen: false })
    const [name, suffix] = r.root.findAll(
      (node) =>
        typeOf(node) === 'Text' &&
        (node.children.includes(LONG_BRANCH) || node.children.includes('hidden'))
    )
    expect(name.children).toEqual([LONG_BRANCH])
    expect(name.props.numberOfLines).toBe(1)
    expect(flat(name).flexShrink).toBe(1)
    expect(flat(name).minWidth).toBe(0)
    expect(suffix.children).toEqual(['hidden'])
    expect(suffix.props.numberOfLines).toBe(1)
    expect(flat(suffix).flexShrink).toBe(0)
    // The space is a margin: a one-line text drops an edge space on the page.
    expect(flat(suffix).marginLeft).toBe(4)
  })
})
