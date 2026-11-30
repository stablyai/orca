import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { preloadRendererLayoutOwner } from '@/runtime/workspace-layout/renderer-layout-owner-slot'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions,
  LOCAL_LAYOUT_STREAM,
  noteLayoutFramePosition
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { provideLayoutFrameWorkspaces } from '@/runtime/workspace-layout/frames/layout-frame-workspaces'
import { isPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { OpenFile } from '../types/open-file'
import type { LayoutApplyReply } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'

const rpc = vi.hoisted((): { replies: ((reply: LayoutApplyReply) => void)[] } => ({
  replies: []
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(() => new Promise<LayoutApplyReply>((resolve) => rpc.replies.push(resolve)))
}))

const paired = vi.hoisted((): { positions: Map<string, (seq: number) => void> } => ({
  positions: new Map()
}))

// A paired server's layout stream: only its transport is faked.
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    target: { kind: string; environmentId?: string },
    _params: unknown,
    _onFrame: unknown,
    _onStatus: unknown,
    onPosition?: (seq: number) => void
  ) => {
    if (onPosition) {
      paired.positions.set(target.environmentId ?? target.kind, onPosition)
    }
    return { close: () => {} }
  }
}))

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

beforeAll(async () => {
  await preloadRendererLayoutOwner()
})

const { useAppStore: store } = await import('@/store/index')
const { openEditorTabThroughLayoutOwner } = await import('./editor-tab-open-through-layout-owner')
const { openWorkspaceLayoutFrameSync } =
  await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')

const WT = 'repo-1::/work/feature'
const FILE = '/work/feature/a.ts'

/** Main's latest framed copy of the workspace: the tab ids its frames show. */
let framedTabIds: string[] = []
let stopFrames: (() => void) | null = null

function frame(ids: string[]): void {
  framedTabIds = ids
  noteLayoutFramePosition(undefined, LOCAL_LAYOUT_STREAM)
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

const file: OpenFile = {
  id: FILE,
  filePath: FILE,
  relativePath: 'a.ts',
  worktreeId: WT,
  language: 'typescript',
  isDirty: false,
  mode: 'edit'
}

function framedTab(id: string): PublishedTab {
  return {
    id,
    kind: 'editor',
    entityId: FILE,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    createdAt: 1,
    customTitle: null,
    color: null
  }
}

function framedWorkspace(): PublishedWorkspaceLayout {
  return {
    worktreeId: WT,
    groups: [],
    tabs: framedTabIds.map(framedTab),
    editorFiles: [],
    browserTabs: []
  }
}

function open(fixedTabId: string) {
  const activateTab = vi.fn()
  store.setState({ activateTab, openFiles: [file] })
  stopFrames = provideLayoutFrameWorkspaces((worktreeId) =>
    worktreeId === WT ? framedWorkspace() : undefined
  )
  beginLayoutFramePositions(LOCAL_LAYOUT_STREAM)
  const tabId = openEditorTabThroughLayoutOwner(store.getState(), {
    fixedTabId,
    fileId: FILE,
    worktreeId: WT,
    contentType: 'editor',
    isPreview: false,
    groupId: undefined,
    selection: 'focus',
    drawHere: () => undefined
  })
  return { tabId, activateTab }
}

afterEach(() => {
  rpc.replies.length = 0
  framedTabIds = []
  stopFrames?.()
  _resetLayoutFramePositionForTests()
  store.setState(store.getInitialState(), true)
})

describe('opening an editor tab through main', () => {
  it('selects the new tab when main’s frame draws it, before the reply after main’s disk write', async () => {
    const { tabId, activateTab } = open('tab-new')
    expect(tabId).toBe('tab-new')
    frame(['tab-new'])
    expect(activateTab).toHaveBeenCalledTimes(1)
    expect(activateTab.mock.calls[0]?.[0]).toBe('tab-new')
    expect(isPendingTab('tab-new')).toBe(false)

    rpc.replies[0]?.({ ok: true, result: {} })
    await flushMicrotasks()
    expect(activateTab).toHaveBeenCalledTimes(1)
  })

  it('a repeat open waits for main’s reply, which names the tab it kept', async () => {
    framedTabIds = ['tab-open']
    const { activateTab } = open('tab-open')
    frame(['tab-open'])
    expect(activateTab).not.toHaveBeenCalled()
    expect(isPendingTab('tab-open')).toBe(true)

    rpc.replies[0]?.({ ok: true, result: { tabId: 'tab-kept' } })
    await flushMicrotasks()
    expect(activateTab.mock.calls.map((call) => call[0])).toEqual(['tab-kept'])
    expect(isPendingTab('tab-open')).toBe(false)
  })

  it('a refused open selects nothing and leaves nothing pending, even if a later frame shows the id', async () => {
    const { activateTab } = open('tab-refused')
    rpc.replies[0]?.({ ok: false, code: 'workspace_not_found' })
    await flushMicrotasks()
    expect(isPendingTab('tab-refused')).toBe(false)

    frame(['tab-refused'])
    expect(activateTab).not.toHaveBeenCalled()
  })

  it('a paired server’s stream neither replaces main’s framed workspaces nor settles a local open', async () => {
    const { activateTab } = open('tab-local')
    const server = openWorkspaceLayoutFrameSync(store, {
      target: { kind: 'environment', environmentId: 'env-1' },
      draws: () => () => false
    })
    server.start()
    framedTabIds = ['tab-local']
    // The server's frame: main's frames still name the tab, but the open belongs to local main.
    paired.positions.get('env-1')?.(1)
    await flushMicrotasks()
    expect(activateTab).not.toHaveBeenCalled()
    expect(isPendingTab('tab-local')).toBe(true)

    server.close()
    frame(['tab-local'])
    expect(activateTab.mock.calls.map((call) => call[0])).toEqual(['tab-local'])
  })
})
