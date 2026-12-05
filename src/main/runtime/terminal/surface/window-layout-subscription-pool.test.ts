// Stage 2 §11 file 2: windows that draw some groups of one workspace get only their part, gaplessly.
import { describe, expect, it } from 'vitest'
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

function harness() {
  const session = splitSession()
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
    liveTitle: (ptyId) => titles.get(ptyId) ?? null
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
    session,
    shares,
    open,
    stream,
    flush,
    title: async (n: number, text: string) => {
      titles.set(`pty-${n}`, text)
      stream.markLiveTitlesDirty(`pty-${n}`)
      await flush()
    },
    write: async (edit: () => void) => {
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
    await h.title(3, 'home again')
    expectParts(observer, windows, h.shares)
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
})
