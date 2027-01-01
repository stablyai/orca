// Windows that draw some groups of one workspace get only their part, gaplessly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '#shared/workspace-layout/layout-cache-oracle-diff'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import { projectLayoutGroups } from '#shared/workspace-layout/client-views/workspace-layout-group-projection'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '#shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '#shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { insertLeafBeside } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const HOST = LOCAL_EXECUTION_HOST_ID
const WS = key(1)

const NOTES = '/repo/notes.md'

/** One workspace: group gA holds t1 and t2, group gB beside it holds t3 and a file. */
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
  session.unifiedTabs![WS]!.push({
    ...session.unifiedTabs![WS]![0]!,
    id: 'notes',
    entityId: NOTES,
    groupId: 'gB',
    contentType: 'editor'
  })
  session.openFilesByWorktree = {
    [WS]: [{ filePath: NOTES, relativePath: 'notes.md', worktreeId: WS, language: 'markdown' }]
  }
  session.tabGroups![WS] = [
    { id: 'gA', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1', 't2'] },
    { id: 'gB', worktreeId: WS, activeTabId: 't3', tabOrder: ['t3', 'notes'] }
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
      getAllWorkspaceSessionPartitionIds: () => [HOST],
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
    const expected =
      share.kind === 'all'
        ? shared
        : {
            ...projectLayoutGroups(shared, share.groupIds),
            filesInOtherWindows: share.groupIds.has('gB') ? [] : [NOTES]
          }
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

/** The kind of each change a window got for the workspace since `from`. */
function changeKinds(window: Window, from: number): string[] {
  return window.events
    .slice(from)
    .flatMap((event) =>
      event.type === 'records' ? event.workspaces.map((change) => change.change) : [event.type]
    )
}

describe('window layout subscriptions drawing part of a workspace', () => {
  it('keeps sending bindings after a pane moves into an earlier tab in the same window', async () => {
    const h = harness()
    const source = h.session.terminalLayoutsByTabId.t2!
    source.root = insertLeafBeside(source.root!, leaf(2), leaf(4), 'right')
    source.ptyIdsByLeafId![leaf(4)] = 'pty-4'
    h.shares.set('observer', { kind: 'all' })
    h.shares.set('main', { kind: 'groups', groupIds: new Set(['gA']) })
    h.shares.set('other', { kind: 'groups', groupIds: new Set(['gB']) })
    const observer = h.open('observer')
    const windows = { main: h.open('main'), other: h.open('other') }

    const move = applyCommandToSession(HOST, h.session, {
      type: 'movePaneToTab',
      workspace: WS,
      tabId: 't2',
      leafId: leaf(4),
      expectedPtyId: 'pty-4',
      targetTabId: 't1',
      targetLeafId: leaf(1),
      side: 'right'
    })
    expect(move.value.ok).toBe(true)
    await h.write(() => Object.assign(h.session, move.session))
    expectParts(observer, windows, h.shares)
    await h.write(() => {
      h.session.terminalLayoutsByTabId.t1!.ptyIdsByLeafId![leaf(4)] = 'replacement'
    })
    const target = replay(observer)!.tabs.find((tab) => tab.id === 't1')!
    expect(target.terminal!.panes).toContainEqual({ leafId: leaf(4), ptyId: 'replacement' })
    expectParts(observer, windows, h.shares)
    expect(windows.other.events).toHaveLength(0)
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

    // A split beside gB joins its claim in the same write.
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
})
