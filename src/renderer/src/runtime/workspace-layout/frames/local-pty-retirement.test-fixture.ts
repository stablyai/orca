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
  const init = () =>
    frame.emit({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 1,
      workspaces: [{ key: WT, layout: makeLayout(WT, initialPanes, { root }) }]
    })
  return { ...frame, status, check, init }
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
  const emit = async (frame: WorkspaceLayoutChangeFrame) => {
    sync.receive(frame)
    await flushMicrotasks()
  }
  const records = (seq: number, changes: WorkspaceLayoutRecordChanges, epoch = 'epoch-1') =>
    emit({
      type: 'records',
      epoch,
      seq,
      workspaces: [{ change: 'records', key, ...changes }]
    })
  const bind = (seq: number, set: PublishedPaneBinding[], epoch = 'epoch-1') =>
    records(seq, { bindings: { set } }, epoch)
  return { store, sync, emit, records, bind }
}
