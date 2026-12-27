import { holdTabPaneTree } from '../intents/layout-owner-pane-tree-holds'
import { onTestFinished, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  PublishedPane,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneBinding,
  WorkspaceLayoutRecordChanges
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { installLayoutFrameApplyCheck } from '../testing/workspace-layout-frame-apply-check.test-fixture'

import { subscribeRuntimeLayout } from './runtime-layout-client'
import type { LayoutFrameSource } from './layout-frame-stream'
import { openWorkspaceLayoutFrameSync } from './workspace-layout-frame-sync'
vi.mock('./runtime-layout-client', () => ({
  subscribeRuntimeLayout: vi.fn(() => ({ close() {} }))
}))
export const WT = 'repo-1::/work/retire'
export const TAB_ID = 'tab-1'
export const LEAF_A = '11111111-1111-4111-8111-111111111111'
export const LEAF_B = '22222222-2222-4222-8222-222222222222'
export const SINGLE_ROOT: TerminalPaneLayoutNode = { type: 'leaf', leafId: LEAF_A }
export const SPLIT_ROOT: TerminalPaneLayoutNode = {
  type: 'split',
  direction: 'vertical',
  ratio: 0.5,
  first: SINGLE_ROOT,
  second: { type: 'leaf', leafId: LEAF_B }
}
export function makeLayout(
  key: string,
  panes: PublishedPane[],
  options?: {
    root?: TerminalPaneLayoutNode
    executionHostId?: ExecutionHostId
    color?: string | null
  }
): PublishedWorkspaceLayout {
  return {
    worktreeId: key,
    groups: [{ id: `grp-${TAB_ID}`, tabIds: [TAB_ID] }],
    groupLayout: { type: 'leaf', groupId: `grp-${TAB_ID}` },
    tabs: [
      {
        id: TAB_ID,
        kind: 'terminal',
        entityId: TAB_ID,
        executionHostId: options?.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
        createdAt: 1_700_000_000_000,
        customTitle: null,
        color: options?.color ?? null,
        terminal: { root: options?.root ?? SINGLE_ROOT, panes }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
}

export const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

export function setupLocal(
  initialPanes: PublishedPane[],
  root: TerminalPaneLayoutNode = SINGLE_ROOT
) {
  const check = installLayoutFrameApplyCheck()
  onTestFinished(() => check.uninstall())
  const frame = setupFrames(WT)
  const status = vi.mocked(subscribeRuntimeLayout).mock.lastCall![3]
  const snapshot = (epoch: string, panes: PublishedPane[], seq = 5) => {
    const layout = makeLayout(WT, panes, { root })
    return frame.emit({ type: 'snapshot', epoch, seq, workspaces: [{ key: WT, layout }] })
  }
  const init = () => snapshot('epoch-1', initialPanes, 1)
  return { ...frame, status, check, init, snapshot }
}

export function setupFrames(key: string, source?: LayoutFrameSource) {
  const store = createTestStore()
  store.setState({
    tabsByWorktree: { [key]: [] },
    unifiedTabsByWorktree: { [key]: [] },
    groupsByWorktree: { [key]: [] }
  })
  const sync = openWorkspaceLayoutFrameSync(store, source)
  onTestFinished(() => sync.close())
  sync.start()
  const emit = (frame: WorkspaceLayoutChangeFrame) => {
    sync.receive(frame)
    return flushMicrotasks()
  }
  const records = (seq: number, changes: WorkspaceLayoutRecordChanges, epoch = 'epoch-1') =>
    emit({ type: 'records', epoch, seq, workspaces: [{ change: 'records', key, ...changes }] })
  const bind = (seq: number, set: PublishedPaneBinding[], epoch = 'epoch-1') =>
    records(seq, { bindings: { set } }, epoch)
  return { store, sync, emit, records, bind }
}

export const pane = (ptyId: string, gen: number) => ({ leafId: LEAF_A, ptyId, ptyGeneration: gen })
export async function attachedHistory() {
  const frame = setupLocal([pane('a', 1)])
  await frame.init()
  const ids = () => frame.store.getState().ptyIdsByTabId[TAB_ID]
  for (const id of ['a', 'b', 'c']) {
    frame.store.getState().updateTabPtyId(TAB_ID, id)
  }
  return { ...frame, ids }
}
export async function heldPair() {
  const frame = await attachedHistory()
  const end = holdTabPaneTree(TAB_ID)
  onTestFinished(end)
  await frame.bind(2, [pane('b', 2)])
  const release = () => {
    end()
    return flushMicrotasks()
  }
  return { ...frame, release }
}
export async function heldHistory() {
  const frame = await heldPair()
  await frame.bind(3, [pane('c', 3)])
  return frame
}
