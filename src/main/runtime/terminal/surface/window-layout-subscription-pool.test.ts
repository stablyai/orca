// Stage 2 §11 file 2: windows that draw some groups of one workspace get only their part, gaplessly.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../../shared/window-ownership/window-group-claims'
import { projectLayoutGroups } from '../../../../shared/workspace-layout/client-views/workspace-layout-group-projection'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const HOST = LOCAL_EXECUTION_HOST_ID
const WS = key(1)

/** One workspace: group gA holds t1 and t2, group gB beside it holds t3. */
function splitSession(): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    activeRepoId: 'repo-1',
    activeWorktreeId: WS,
    activeTabId: 't1',
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (const [n, tabId] of [
    [1, 't1'],
    [2, 't2'],
    [3, 't3']
  ] as const) {
    addTerminal(session, WS, tabId, [leaf(n)])
    session.tabsByWorktree[WS]!.at(-1)!.ptyId = `pty-${n}`
    session.terminalLayoutsByTabId[tabId]!.ptyIdsByLeafId = { [leaf(n)]: `pty-${n}` }
  }
  for (const tab of session.unifiedTabs![WS]!) {
    tab.groupId = tab.id === 't3' ? 'gB' : 'gA'
  }
  session.tabGroups![WS] = [
    { id: 'gA', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1', 't2'] },
    { id: 'gB', worktreeId: WS, activeTabId: 't3', tabOrder: ['t3'] }
  ]
  session.tabGroupLayouts![WS] = {
    type: 'split',
    direction: 'horizontal',
    ratio: 0.6,
    first: { type: 'leaf', groupId: 'gA' },
    second: { type: 'leaf', groupId: 'gB' }
  }
  return session
}

function harness(options?: { isQuitting?: () => boolean }) {
  let session = splitSession()
  const titles = new Map<string, string>()
  let written: ((host: typeof HOST | null, workspaces?: ReadonlySet<string>) => void) | null = null
  const stream = new WorkspaceLayoutStream({
    store: () => ({
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => [HOST],
      onWorkspaceSessionWritten: (listener) => {
        written = listener
        return () => {}
      },
      onWorkspaceSessionOperationEnded: () => () => {}
    }),
    homeHostId: () => HOST,
    liveTitle: (ptyId) => titles.get(ptyId) ?? null,
    isQuitting: options?.isQuitting
  })
  const shares = new Map<string, WorkspaceShare>()
  const open = (windowKey: string) => {
    const events: WorkspaceLayoutStreamEvent[] = []
    const sub = stream.subscribeForWindow({
      windowKey,
      shareOf: () => shares.get(windowKey) ?? { kind: 'none' },
      onEvent: (event) => events.push(event)
    })
    return { events, snapshot: sub.snapshot, sub }
  }
  const flush = () => stream.replyAfterCommit(async () => ({}))
  return {
    get session() {
      return session
    },
    shares,
    open,
    stream,
    flush,
    setSession: (edit: () => void) => {
      session = structuredClone(session)
      edit()
      written!(HOST, new Set([WS]))
    },
    setTitleOnly: (n: number, text: string) => {
      titles.set(`pty-${n}`, text)
      stream.markLiveTitlesDirty(`pty-${n}`)
    },
    title: async (n: number, text: string) => {
      titles.set(`pty-${n}`, text)
      stream.markLiveTitlesDirty(`pty-${n}`)
      await flush()
    },
    write: async (edit: () => void) => {
      // The store hands out a new session per write; the projection reads changes by reference.
      session = structuredClone(session)
      edit()
      written!(HOST, new Set([WS]))
      await flush()
    }
  }
}

type Window = ReturnType<ReturnType<typeof harness>['open']>

/** What a renderer holds after its snapshot and frames; a gap or a partial change for an unknown workspace fails. */
function replay(window: Window): PublishedWorkspaceLayout | undefined {
  const drawn = new Map(window.snapshot.map((entry) => [entry.key, entry.layout]))
  let last = 0
  for (const event of window.events) {
    expect(event.seq).toBe(last + 1)
    last = event.seq!
    if (event.type === 'records') {
      for (const change of event.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(drawn.get(change.key), change)
        if (next) {
          drawn.set(change.key, next)
        } else {
          drawn.delete(change.key)
        }
      }
    } else if (event.type === 'workspace') {
      drawn.set(event.key, event.layout)
    } else {
      drawn.delete(event.key)
    }
  }
  return drawn.get(WS)
}

/** Each window holds exactly its part of the shared layout; together they hold every tab once. */
function expectParts(
  full: Window,
  windows: Record<string, Window>,
  shares: Map<string, WorkspaceShare>
) {
  const shared = replay(full)!
  const tabs: string[] = []
  for (const [windowKey, window] of Object.entries(windows)) {
    const share = shares.get(windowKey) ?? { kind: 'none' }
    const held = replay(window)
    if (share.kind === 'none') {
      expect(held).toBeUndefined()
      continue
    }
    const expected = share.kind === 'all' ? shared : projectLayoutGroups(shared, share.groupIds)
    expect(held).toEqual(expected)
    tabs.push(...held!.tabs.map((tab) => tab.id))
  }
  expect(tabs.sort()).toEqual(shared.tabs.map((tab) => tab.id).sort())
}

it('tracks an old close as a hidden tab is laid out again and later exits', async () => {
  const closedAt = 1_750_000_000_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(closedAt)
  onTestFinished(() => clock.mockRestore())
  const h = harness()
  h.shares.set('window-a', { kind: 'groups', groupIds: new Set(['gA']) })
  const close = { worktreeId: WS, closedAt, reason: 'user' } as const
  h.session.closedTerminalTabTombstonesByTabId = { t3: close }
  const window = h.open('window-a')
  expect(replay(window)).toMatchObject({
    hasHiddenGroups: true,
    closedTerminalTabs: { t3: { closedAt: close.closedAt, reason: 'user', liveInLayout: true } }
  })

  await h.write(() => {
    h.session.tabsByWorktree[WS] = h.session.tabsByWorktree[WS]!.filter((tab) => tab.id !== 't3')
    h.session.unifiedTabs![WS] = h.session.unifiedTabs![WS]!.filter((tab) => tab.id !== 't3')
    const hidden = h.session.tabGroups![WS]!.find((group) => group.id === 'gB')!
    hidden.tabOrder = []
    hidden.activeTabId = null
    delete h.session.terminalLayoutsByTabId.t3
  })

  expect(replay(window)?.closedTerminalTabs).toEqual({
    t3: { closedAt: close.closedAt, reason: 'user' }
  })
  window.sub.unsubscribe()
})

function frameKeys(window: Window, from: number): string[] {
  return window.events
    .slice(from)
    .flatMap((event) =>
      event.type === 'records'
        ? event.workspaces.flatMap((change) =>
            change.change === 'records'
              ? [
                  ...(change.tabs?.set ?? []).map((tab) => tab.id),
                  ...(change.paneTrees?.set ?? []).map((tree) => tree.tabId),
                  ...(change.bindings?.set ?? []).map((binding) => binding.leafId)
                ]
              : [change.change]
          )
        : [event.type]
    )
}

/** Every tab row, pane tree and binding key a window's records frames name since `from`; replay cannot see a leak. */
function recordKeys(window: Window, from: number) {
  const keys = {
    tabs: new Set<string>(),
    paneTrees: new Set<string>(),
    bindings: new Set<string>()
  }
  for (const event of window.events.slice(from)) {
    for (const change of event.type === 'records' ? event.workspaces : []) {
      if (change.change !== 'records') {
        continue
      }
      for (const tab of change.tabs?.set ?? []) {
        keys.tabs.add(tab.id)
      }
      for (const tree of change.paneTrees?.set ?? []) {
        keys.paneTrees.add(tree.tabId)
      }
      for (const id of change.paneTrees?.removed ?? []) {
        keys.paneTrees.add(id)
      }
      for (const binding of change.bindings?.set ?? []) {
        keys.bindings.add(binding.leafId)
      }
      for (const id of change.bindings?.removed ?? []) {
        keys.bindings.add(id)
      }
    }
  }
  return {
    tabs: [...keys.tabs].sort(),
    paneTrees: [...keys.paneTrees].sort(),
    bindings: [...keys.bindings].sort()
  }
}

/** The kind of each change a window got for the workspace since `from`. */
function changeKinds(window: Window, from: number): string[] {
  return window.events
    .slice(from)
    .flatMap((event) =>
      event.type === 'records' ? event.workspaces.map((change) => change.change) : [event.type]
    )
}

/** Four groups, one terminal each: gA (t1), gB (t2), gC (t3), gD (t4). */
function fourGroups(session: WorkspaceSessionState): void {
  addTerminal(session, WS, 't4', [leaf(4)])
  session.tabsByWorktree[WS]!.at(-1)!.ptyId = 'pty-4'
  session.terminalLayoutsByTabId.t4!.ptyIdsByLeafId = { [leaf(4)]: 'pty-4' }
  const groups = ['gA', 'gB', 'gC', 'gD']
  for (const tab of session.unifiedTabs![WS]!) {
    tab.groupId = groups[Number(tab.id.slice(1)) - 1]!
  }
  session.tabGroups![WS] = groups.map((id, index) => ({
    id,
    worktreeId: WS,
    activeTabId: `t${index + 1}`,
    tabOrder: [`t${index + 1}`]
  }))
  const leafOf = (groupId: string) => ({ type: 'leaf' as const, groupId })
  session.tabGroupLayouts![WS] = {
    type: 'split',
    direction: 'horizontal',
    ratio: 0.5,
    first: {
      type: 'split',
      direction: 'vertical',
      ratio: 0.5,
      first: leafOf('gA'),
      second: leafOf('gB')
    },
    second: {
      type: 'split',
      direction: 'vertical',
      ratio: 0.5,
      first: leafOf('gC'),
      second: leafOf('gD')
    }
  }
}

describe('window layout subscriptions drawing part of a workspace', () => {
  function popped() {
    const h = harness()
    h.shares.set('observer', { kind: 'all' })
    h.shares.set('main', { kind: 'groups', groupIds: new Set(['gA']) })
    h.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB']) })
    const observer = h.open('observer')
    const main = h.open('main')
    const tabWindow = h.open('tab-window')
    return { h, observer, windows: { main, 'tab-window': tabWindow } }
  }

  it('a workspace new to the stream reaches each window as only its part (claims restored first)', async () => {
    const h = harness()
    const full = structuredClone(h.session)
    h.shares.set('observer', { kind: 'all' })
    const observer = h.open('observer')
    // Restore reserves the claims before the workspace's layout arrives (a host that connects later).
    await h.write(() => {
      delete h.session.unifiedTabs![WS]
      delete h.session.tabGroups![WS]
      delete h.session.tabGroupLayouts![WS]
      delete h.session.tabsByWorktree[WS]
      h.session.terminalLayoutsByTabId = {}
    })
    h.shares.set('main', { kind: 'groups', groupIds: new Set(['gA']) })
    h.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB']) })
    const windows = { main: h.open('main'), 'tab-window': h.open('tab-window') }
    expect(replay(windows['tab-window'])).toBeUndefined()

    await h.write(() => Object.assign(h.session, structuredClone(full)))

    expectParts(observer, windows, h.shares)
    expect(replay(windows['tab-window'])!.tabs.map((tab) => tab.id)).toEqual(['t3'])
  })

  it('a title change for a tab a window does not show sends that window nothing', async () => {
    const { h, observer, windows } = popped()
    expectParts(observer, windows, h.shares)
    expect(windows.main.snapshot[0]!.layout.tabs.map((tab) => tab.id)).toEqual(['t1', 't2'])
    expect(windows['tab-window'].snapshot[0]!.layout.groupLayout).toEqual({
      type: 'leaf',
      groupId: 'gB'
    })

    await h.title(3, 'building…')
    expect(windows.main.events).toEqual([])
    expect(windows['tab-window'].events).toHaveLength(1)
    expect(frameKeys(windows['tab-window'], 0)).not.toContain('t1')

    await h.title(1, 'tests…')
    expect(windows['tab-window'].events).toHaveLength(1)
    expect(windows.main.events).toHaveLength(1)
    expectParts(observer, windows, h.shares)
  })

  it('a structural change yields a correct diff for both windows', async () => {
    const { h, observer, windows } = popped()
    await h.title(2, 'before the move')
    // t2 moves into the popped group and the shared split's ratio changes.
    await h.write(() => {
      const [gA, gB] = h.session.tabGroups![WS]!
      gA!.tabOrder = ['t1']
      gB!.tabOrder = ['t3', 't2']
      h.session.unifiedTabs![WS]!.find((tab) => tab.id === 't2')!.groupId = 'gB'
      h.session.tabGroupLayouts![WS] = {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.3,
        first: { type: 'leaf', groupId: 'gA' },
        second: { type: 'leaf', groupId: 'gB' }
      }
    })
    expectParts(observer, windows, h.shares)
    const tabWindow = replay(windows['tab-window'])!
    expect(tabWindow.tabs.map((tab) => tab.id).sort()).toEqual(['t2', 't3'])
    // The arriving tab came whole, so its window holds its pane state too.
    expect(tabWindow.tabs.find((tab) => tab.id === 't2')!.terminal!.panes[0]!.liveTitle).toBe(
      'before the move'
    )
    // The owner's view lost a tab but drew no split, so it saw no ratio.
    expect(replay(windows.main)!.groupLayout).toEqual({ type: 'leaf', groupId: 'gA' })

    const seen = windows.main.events.length
    await h.title(2, 'after the move')
    expect(windows.main.events.length).toBe(seen)
    expectParts(observer, windows, h.shares)
  })

  it('each window stays gapless across claim changes, with and without a layout write', async () => {
    const h = harness()
    h.shares.set('observer', { kind: 'all' })
    h.shares.set('main', { kind: 'all' })
    const observer = h.open('observer')
    const windows = { main: h.open('main'), 'tab-window': h.open('tab-window') }
    expectParts(observer, windows, h.shares)

    // Pop gB out: a claim change alone.
    h.shares.set('main', { kind: 'groups', groupIds: new Set(['gA']) })
    h.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB']) })
    h.stream.publishOwnerChange([workspaceIdentityOf(HOST, WS)])
    expectParts(observer, windows, h.shares)
    // The owner lost a group it drew, so it got a diff, not the workspace again.
    expect(frameKeys(windows.main, 0)).not.toContain('layout')

    // A split beside gB joins its claim in the same write (S7).
    await h.write(() => {
      addTerminal(h.session, WS, 't4', [leaf(4)], { groupId: 'gC' })
      h.session.tabGroups![WS] = [
        ...splitSession().tabGroups![WS]!,
        { id: 'gC', worktreeId: WS, activeTabId: 't4', tabOrder: ['t4'] }
      ]
      const tree = splitSession().tabGroupLayouts![WS]!
      if (tree.type === 'split') {
        h.session.tabGroupLayouts![WS] = {
          ...tree,
          second: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: tree.second,
            second: { type: 'leaf', groupId: 'gC' }
          }
        }
      }
      h.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB', 'gC']) })
    })
    expectParts(observer, windows, h.shares)
    const seen = windows.main.events.length
    await h.title(4, 'new pane')
    expect(windows.main.events.length).toBe(seen)

    // Everything moves back.
    h.shares.set('main', { kind: 'all' })
    h.shares.set('tab-window', { kind: 'none' })
    h.stream.publishOwnerChange([workspaceIdentityOf(HOST, WS)])
    expectParts(observer, windows, h.shares)
    const back = windows.main.events.length
    await h.title(3, 'home again')
    expectParts(observer, windows, h.shares)
    // Back to all of the workspace: a title tick is a records frame, not the workspace again.
    expect(changeKinds(windows.main, back)).toEqual(['records'])
  })
  it('a share that changes on a layout frame, with no owner change, is not kept stale', async () => {
    const h = harness()
    h.shares.set('observer', { kind: 'all' })
    // Claims reserved before the layout was read: the owner was answered all.
    h.shares.set('main', { kind: 'all' })
    const observer = h.open('observer')
    const windows = { main: h.open('main'), 'tab-window': h.open('tab-window') }
    await h.write(() => {
      h.session.tabGroupLayouts![WS] = {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.4,
        first: { type: 'leaf', groupId: 'gA' },
        second: { type: 'leaf', groupId: 'gB' }
      }
      h.shares.set('main', { kind: 'groups', groupIds: new Set(['gA']) })
      h.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB']) })
    })
    expectParts(observer, windows, h.shares)
    const seen = windows.main.events.length
    await h.title(3, 'only the tab window')
    expect(windows.main.events.length).toBe(seen)
    expectParts(observer, windows, h.shares)
  })
  it('pane bindings and splits reach only the window that shows the pane', async () => {
    const { h, observer, windows } = popped()
    const from = { main: windows.main.events.length, tab: windows['tab-window'].events.length }
    await h.write(() => {
      for (const [tabId, n] of [
        ['t1', 1],
        ['t3', 3]
      ] as const) {
        const tree = h.session.terminalLayoutsByTabId[tabId]!
        tree.root = {
          type: 'split',
          direction: 'vertical',
          ratio: 0.5,
          first: { type: 'leaf', leafId: leaf(n) },
          second: { type: 'leaf', leafId: leaf(10 + n) }
        }
        tree.ptyIdsByLeafId = { ...tree.ptyIdsByLeafId, [leaf(10 + n)]: `pty-${10 + n}` }
      }
      h.session.terminalLayoutsByTabId.t2!.ptyIdsByLeafId = { [leaf(2)]: 'pty-2b' }
      h.session.terminalLayoutsByTabId.t3!.ptyIdsByLeafId = {
        [leaf(3)]: 'pty-3b',
        [leaf(13)]: 'pty-13'
      }
    })
    expectParts(observer, windows, h.shares)
    expect(recordKeys(windows.main, from.main)).toEqual({
      tabs: [],
      paneTrees: ['t1'],
      bindings: [leaf(11), leaf(2)].sort()
    })
    expect(recordKeys(windows['tab-window'], from.tab)).toEqual({
      tabs: [],
      paneTrees: ['t3'],
      bindings: [leaf(13), leaf(3)].sort()
    })
    // Neither window was sent its part again.
    expect(changeKinds(windows.main, from.main)).toEqual(['records'])
    expect(changeKinds(windows['tab-window'], from.tab)).toEqual(['records'])
    // The new pane's own status reaches its window, which shows it bound.
    await h.title(11, 'split pane')
    expect(recordKeys(windows['tab-window'], from.tab).paneTrees).toEqual(['t3'])
    expect(
      replay(windows.main)!
        .tabs.find((tab) => tab.id === 't1')!
        .terminal!.panes.map((pane) => [pane.ptyId, pane.liveTitle])
    ).toEqual([
      ['pty-1', undefined],
      ['pty-11', 'split pane']
    ])
    expectParts(observer, windows, h.shares)

    // A rename and a pane close: each window hears only of its own tabs and panes.
    const again = { main: windows.main.events.length, tab: windows['tab-window'].events.length }
    await h.write(() => {
      for (const tab of h.session.unifiedTabs![WS]!) {
        if (tab.id === 't3') {
          tab.customLabel = 'renamed'
        }
      }
      h.session.tabsByWorktree[WS]!.find((row) => row.id === 't3')!.customTitle = 'renamed'
      for (const [tabId, n] of [
        ['t1', 1],
        ['t3', 3]
      ] as const) {
        h.session.terminalLayoutsByTabId[tabId]!.root = { type: 'leaf', leafId: leaf(n) }
        h.session.terminalLayoutsByTabId[tabId]!.ptyIdsByLeafId = { [leaf(n)]: `pty-${n}` }
      }
    })
    expectParts(observer, windows, h.shares)
    expect(recordKeys(windows.main, again.main)).toEqual({
      tabs: [],
      paneTrees: ['t1'],
      bindings: [leaf(11)]
    })
    expect(recordKeys(windows['tab-window'], again.tab).tabs).toEqual(['t3'])
    expect(recordKeys(windows['tab-window'], again.tab).bindings).toEqual(
      [leaf(13), leaf(3)].sort()
    )
  })

  it('an owner change moves a group between two tab windows that each keep another one', () => {
    const h = harness()
    fourGroups(h.session)
    const set = (main: string[], left: string[], right: string[]) => {
      h.shares.set('main', { kind: 'groups', groupIds: new Set(main) })
      h.shares.set('left', { kind: 'groups', groupIds: new Set(left) })
      h.shares.set('right', { kind: 'groups', groupIds: new Set(right) })
    }
    h.shares.set('observer', { kind: 'all' })
    set(['gA'], ['gB', 'gC'], ['gD'])
    const observer = h.open('observer')
    const windows = { main: h.open('main'), left: h.open('left'), right: h.open('right') }
    expectParts(observer, windows, h.shares)

    set(['gA'], ['gB'], ['gC', 'gD'])
    h.stream.publishOwnerChange([workspaceIdentityOf(HOST, WS)])
    expectParts(observer, windows, h.shares)
    // The losing window gets a diff; the gaining one is sent its whole part, browser state included.
    expect(changeKinds(windows.left, 0)).toEqual(['records'])
    expect(changeKinds(windows.right, 0)).toEqual(['layout'])
    expect(windows.main.events).toEqual([])
  })

  it('a claim dropped inside a layout write takes the window back to all, or to none', async () => {
    const { h, observer, windows } = popped()
    await h.write(() => {
      h.session.tabGroupLayouts![WS] = {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.2,
        first: { type: 'leaf', groupId: 'gA' },
        second: { type: 'leaf', groupId: 'gB' }
      }
      h.shares.set('main', { kind: 'all' })
      h.shares.set('tab-window', { kind: 'none' })
    })
    expectParts(observer, windows, h.shares)
    expect(replay(windows.main)!.groupLayout).toMatchObject({ type: 'split', ratio: 0.2 })
    const seen = windows['tab-window'].events.length
    await h.title(3, 'home')
    expect(windows['tab-window'].events.length).toBe(seen)
    expectParts(observer, windows, h.shares)
  })
  it('structural changes inside a window part, and a share change on a title frame', async () => {
    const h = harness()
    fourGroups(h.session)
    h.shares.set('observer', { kind: 'all' })
    h.shares.set('main', { kind: 'groups', groupIds: new Set(['gA']) })
    h.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB', 'gC', 'gD']) })
    const observer = h.open('observer')
    const windows = { main: h.open('main'), 'tab-window': h.open('tab-window') }
    const tree = () => h.session.tabGroupLayouts![WS]!
    const step = async (edit: () => void) => {
      await h.write(edit)
      expectParts(observer, windows, h.shares)
    }

    // A ratio inside the tab window's part, alone.
    await step(() => {
      const root = tree()
      if (root.type === 'split' && root.second.type === 'split') {
        root.second = { ...root.second, ratio: 0.25 }
      }
    })
    expect(replay(windows['tab-window'])!.groupLayout).toMatchObject({ second: { ratio: 0.25 } })
    // A tab added to a group the tab window shows, reordered, then closed.
    await step(() => {
      const groups = h.session.tabGroups![WS]!
      const groupTree = tree()
      addTerminal(h.session, WS, 't5', [leaf(5)], { groupId: 'gB' })
      groups[1]!.tabOrder = ['t2', 't5']
      h.session.tabGroups![WS] = groups
      h.session.tabGroupLayouts![WS] = groupTree
    })
    await step(() => {
      h.session.tabGroups![WS]![1]!.tabOrder = ['t5', 't2']
    })
    await step(() => {
      h.session.tabGroups![WS]![1]!.tabOrder = ['t2']
      h.session.unifiedTabs![WS] = h.session.unifiedTabs![WS]!.filter((tab) => tab.id !== 't5')
      h.session.tabsByWorktree[WS] = h.session.tabsByWorktree[WS]!.filter((tab) => tab.id !== 't5')
    })
    expect(windows.main.events).toEqual([])

    // gD goes to main; the next frame is only a title tick.
    h.shares.set('main', { kind: 'groups', groupIds: new Set(['gA', 'gD']) })
    h.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB', 'gC']) })
    await h.title(4, 'moved')
    expectParts(observer, windows, h.shares)
  })

  it('delivers explicit replyAfterCommit frames during quit while keeping background updates and commit notifications deferred', async () => {
    let quitting = false
    const h = harness({ isQuitting: () => quitting })
    h.shares.set('popout', { kind: 'all' })
    const popout = h.open('popout')
    const commits: { hostIds: readonly string[] | null }[] = []
    h.stream.onLayoutOperationCommitted((event) => commits.push(event))
    expect(popout.events).toEqual([])

    quitting = true
    // Background live-title updates remain suppressed while quitting.
    h.setTitleOnly(1, 'suppressed-during-quit')
    await Promise.resolve()
    expect(popout.events).toEqual([])

    // Explicit layout RPCs (e.g. closing an editor tab after Save in a Quit prompt) still flush their answering frame,
    // while keeping commit notifications deferred until ownership unfreezes after cancel.
    const reply = await h.stream.replyAfterCommit(async () => {
      h.setSession(() => {
        h.session.tabGroups![WS]![0]!.tabOrder = ['t1']
        h.session.unifiedTabs![WS] = h.session.unifiedTabs![WS]!.filter((tab) => tab.id !== 't2')
        h.session.tabsByWorktree[WS] = h.session.tabsByWorktree[WS]!.filter(
          (tab) => tab.id !== 't2'
        )
      })
      return { ok: true }
    }, 'popout')
    expect(reply.ok).toBe(true)
    expect(reply.frameSeq).toBe(1)
    expect(popout.events).toHaveLength(1)
    expect(replay(popout)!.tabs.map((tab) => tab.id)).toEqual(['t1', 't3'])
    expect(commits).toEqual([])

    // Background updates and deferred commit notifications flush once quit is aborted.
    h.setTitleOnly(1, 'after-cancel')
    await Promise.resolve()
    expect(popout.events).toHaveLength(1)
    expect(commits).toEqual([])

    quitting = false
    h.stream.resumeAfterQuitAborted()
    expect(popout.events).toHaveLength(2)
    expect(commits).toEqual([{ hostIds: [HOST] }])
  })
})
