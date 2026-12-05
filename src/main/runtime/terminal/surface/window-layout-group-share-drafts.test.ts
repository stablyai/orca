// Stage 2 §11 file 2: a window drawing some groups gets only its part's drafts and browser state,
// and a tab moving into it brings both along.
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../../shared/window-ownership/window-group-claims'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS = 'repo-a::/work/wt-1'
const FA = '/work/wt-1/a.ts'
const FB = '/work/wt-1/b.ts'
const KA = editorFileKey({ filePath: FA })
const KB = editorFileKey({ filePath: FB })

type Tab = NonNullable<WorkspaceSessionState['unifiedTabs']>[string][number]

const file = (filePath: string, draft: string) => ({
  filePath,
  relativePath: filePath.split('/').pop()!,
  worktreeId: WS,
  language: 'typescript',
  dirtyDraftContent: draft,
  lastKnownDiskSignature: 'sig'
})

const browser = (id: string) => ({
  id,
  worktreeId: WS,
  url: `http://x/${id}`,
  title: id,
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1,
  activePageId: `${id}-p`,
  pageIds: [`${id}-p`]
})

const page = (id: string) => {
  const { activePageId: _active, pageIds: _pages, ...rest } = browser(id)
  return { ...rest, id: `${id}-p`, workspaceId: id }
}

const tab = (id: string, entityId: string, groupId: string, contentType: Tab['contentType']) => ({
  id,
  entityId,
  groupId,
  worktreeId: WS,
  contentType,
  label: id,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

/** gA holds editor eA (a.ts) and browser bA; gB holds editor eB (b.ts) and browser bB. Both files have drafts. */
function world() {
  let session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [WS]: [file(FA, 'draft A'), file(FB, 'draft B')] },
    browserTabsByWorktree: { [WS]: [browser('bw1'), browser('bw2')] },
    browserPagesByWorkspace: { bw1: [page('bw1')], bw2: [page('bw2')] },
    unifiedTabs: {
      [WS]: [
        tab('eA', FA, 'gA', 'editor'),
        tab('bA', 'bw1', 'gA', 'browser'),
        tab('eB', FB, 'gB', 'editor'),
        tab('bB', 'bw2', 'gB', 'browser')
      ]
    },
    tabGroups: {
      [WS]: [
        { id: 'gA', worktreeId: WS, activeTabId: 'eA', tabOrder: ['eA', 'bA'] },
        { id: 'gB', worktreeId: WS, activeTabId: 'eB', tabOrder: ['eB', 'bB'] }
      ]
    },
    tabGroupLayouts: {
      [WS]: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'gA' },
        second: { type: 'leaf', groupId: 'gB' }
      }
    }
  }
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
    liveTitle: () => null
  })
  const shares = new Map<string, WorkspaceShare>([
    ['main', { kind: 'groups', groupIds: new Set(['gA']) }],
    ['tab-window', { kind: 'groups', groupIds: new Set(['gB']) }]
  ])
  const open = (windowKey: string) => {
    const events: WorkspaceLayoutStreamEvent[] = []
    const sub = stream.subscribeForWindow({
      windowKey,
      shareOf: () => shares.get(windowKey) ?? { kind: 'none' },
      onEvent: (event) => events.push(event)
    })
    return { events, snapshot: sub.snapshot }
  }
  /** Move a tab into another group, as a layout command would; the store hands out a new session per write. */
  const move = async (tabId: string, to: string) => {
    session = structuredClone(session)
    for (const t of session.unifiedTabs![WS]!) {
      if (t.id === tabId) {
        t.groupId = to
      }
    }
    for (const group of session.tabGroups![WS]!) {
      group.tabOrder = group.tabOrder.filter((id) => id !== tabId)
      if (group.id === to) {
        group.tabOrder.push(tabId)
      }
    }
    written!(HOST, new Set([WS]))
    await stream.replyAfterCommit(async () => ({}))
  }
  /** Any other session write. */
  const write = async (edit: (state: WorkspaceSessionState) => void) => {
    session = structuredClone(session)
    edit(session)
    written!(HOST, new Set([WS]))
    await stream.replyAfterCommit(async () => ({}))
  }
  return { open, move, write, shares, stream }
}

/** What a renderer holds after its snapshot and frames. */
function replay(window: ReturnType<ReturnType<typeof world>['open']>): PublishedWorkspaceLayout {
  let held: PublishedWorkspaceLayout | undefined = window.snapshot[0]?.layout
  for (const event of window.events) {
    if (event.type === 'records') {
      for (const change of event.workspaces) {
        held = applyWorkspaceLayoutRecordChange(held, change)
      }
    }
  }
  return held!
}

const part = (layout: PublishedWorkspaceLayout) => ({
  files: layout.editorFiles.map((f) => f.filePath).sort(),
  drafts: Object.keys(layout.editorDrafts ?? {}).sort(),
  browserTabs: layout.browserTabs.map((t) => t.id).sort(),
  browserStates: Object.keys(layout.browserTabStates ?? {}).sort(),
  pages: Object.keys(layout.browserPagesByWorkspace ?? {}).sort()
})

describe('drafts and browser state of a window that draws part of a workspace', () => {
  it('each window gets only its part, and a moved tab brings its draft or browser state', async () => {
    const w = world()
    const main = w.open('main')
    const tabWindow = w.open('tab-window')
    expect(part(replay(main))).toEqual({
      files: [FA],
      drafts: [KA],
      browserTabs: ['bw1'],
      browserStates: ['bw1'],
      pages: ['bw1']
    })
    expect(part(replay(tabWindow))).toEqual({
      files: [FB],
      drafts: [KB],
      browserTabs: ['bw2'],
      browserStates: ['bw2'],
      pages: ['bw2']
    })

    // An editor tab with a draft moves into the tab window.
    await w.move('eA', 'gB')
    expect(part(replay(main))).toMatchObject({ files: [], drafts: [], browserTabs: ['bw1'] })
    expect(part(replay(tabWindow))).toMatchObject({
      files: [FA, FB].sort(),
      drafts: [KA, KB].sort()
    })

    // A browser tab moves into the owner's window, with its live state and pages.
    await w.move('bB', 'gA')
    expect(part(replay(main))).toEqual({
      files: [],
      drafts: [],
      browserTabs: ['bw1', 'bw2'],
      browserStates: ['bw1', 'bw2'],
      pages: ['bw1', 'bw2']
    })
    expect(part(replay(tabWindow)).browserTabs).toEqual([])
  })
  it('file and browser tab details reach only the window that shows them', async () => {
    const w = world()
    const main = w.open('main')
    const tabWindow = w.open('tab-window')
    await w.write((state) => {
      state.openFilesByWorktree![WS] = state.openFilesByWorktree![WS]!.map((f) => ({
        ...f,
        language: 'markdown'
      }))
    })
    // Each kind alone must still reach the window that shows it.
    expect(replay(main).editorFiles.map((f) => f.language)).toEqual(['markdown'])
    await w.write((state) => {
      state.browserTabsByWorktree![WS] = state.browserTabsByWorktree![WS]!.map((b) => ({
        ...b,
        sessionProfileId: 'work'
      }))
    })
    for (const [window, path, browserId] of [
      [main, FA, 'bw1'],
      [tabWindow, FB, 'bw2']
    ] as const) {
      const held = replay(window)
      expect(held.editorFiles.map((f) => [f.filePath, f.language])).toEqual([[path, 'markdown']])
      expect(held.browserTabs.map((b) => [b.id, b.sessionProfileId])).toEqual([[browserId, 'work']])
    }
  })

  it('a window that loses a group on an owner change loses its drafts', () => {
    const w = world()
    w.shares.set('main', { kind: 'groups', groupIds: new Set(['gA', 'gB']) })
    w.shares.set('tab-window', { kind: 'none' })
    const main = w.open('main')
    expect(part(replay(main)).drafts).toEqual([KA, KB].sort())

    w.shares.set('main', { kind: 'groups', groupIds: new Set(['gA']) })
    w.shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gB']) })
    w.stream.publishOwnerChange([workspaceIdentityOf(HOST, WS)])
    expect(part(replay(main))).toMatchObject({ files: [FA], drafts: [KA] })
  })
})
