import * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { expect, it, vi } from 'vitest'
import {
  createEditorStore,
  createEditorTabsStore
} from '@/store/slices/editor/editor-slice-test-harness'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import {
  hasPendingEntityTab,
  retirePendingWorkspaceTabs
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import * as ResolveOwner from '@/lib/workspace/ownership/resolve-owner'
import { resolveMarkdownPreviewTarget } from '@/store/slices/editor/file-ids/editor-file-ids'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { openDroppedMarkdownPreview } from './open-dropped-markdown-preview'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal<typeof RuntimeRpcCallModule>())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const file = {
  filePath: '/repo/docs/guide.md',
  relativePath: 'docs/guide.md',
  worktreeId: 'wt-1',
  runtimeEnvironmentId: null,
  language: 'markdown'
}

it('does not accept a file id when no editor tab was drawn', async () => {
  const store = createEditorStore()
  expect(await openDroppedMarkdownPreview(store.getState, file, 'wt-1')).toBe(false)
})

it('opens the ordinary preview linked to the existing edit buffer', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    const editId = store.getState().openFile({ ...file, mode: 'edit' })
    expect(typeof editId).toBe('string')
    if (typeof editId !== 'string') {
      throw new Error('Expected an editor file id')
    }
    await drawn.settle()
    store.getState().setEditorDraft(editId, 'unsaved text')
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await opening).toBe(true)
    const preview = store.getState().openFiles.find((entry) => entry.mode === 'markdown-preview')
    expect(preview?.markdownPreviewSourceFileId).toBe(editId)
    expect(store.getState().editorDrafts[editId]).toBe('unsaved text')
    expect(
      store.getState().unifiedTabsByWorktree['wt-1']?.some((tab) => tab.entityId === preview?.id)
    ).toBe(true)
  } finally {
    drawn.close()
  }
})

it('falls back when a new group placement is refused despite an existing preview', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    const first = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await first).toBe(true)
    const left = store.getState().groupsByWorktree['wt-1']?.[0]?.id
    if (!left) {
      throw new Error('Expected a group')
    }
    const right = store.getState().createEmptySplitGroup('wt-1', left, 'right', { activate: true })
    if (!right) {
      throw new Error('Expected a split group')
    }
    await drawn.settle()
    layoutApplyTestTransport.answerWith({ refuse: 'invalid_params' })
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await opening).toBe(false)
    expect(store.getState().unifiedTabsByWorktree['wt-1']?.map((tab) => tab.groupId)).toEqual([
      left
    ])
  } finally {
    drawn.close()
  }
})

it('settles and releases the placement when a store subscriber throws during opening', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  const { id } = resolveMarkdownPreviewTarget(store.getState(), file, null)
  let unsubscribe = () => {}
  try {
    unsubscribe = store.subscribe(() => {
      unsubscribe()
      throw new Error('subscriber failed')
    })
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    const result = await Promise.race([
      opening,
      new Promise((resolve) => setTimeout(() => resolve('timed out'), 200))
    ])
    expect(result).toBe(false)
    expect(hasPendingEntityTab('wt-1', id)).toBe(false)
  } finally {
    unsubscribe()
    drawn.close()
  }
})

it('reuses the preview in the requested group without drawing another tab', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    const first = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await first).toBe(true)
    const before = store.getState().unifiedTabsByWorktree['wt-1']?.map((tab) => tab.id)
    const reopened = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await reopened).toBe(true)
    expect(store.getState().unifiedTabsByWorktree['wt-1']?.map((tab) => tab.id)).toEqual(before)
  } finally {
    drawn.close()
  }
})

it('does not fall back while an accepted placement waits for its frame', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    layoutApplyTestTransport.answerWith((command) =>
      command.type === 'openEditorTab'
        ? { ok: true, result: { tabId: command.tabId }, frameSeq: 1000 }
        : 'apply'
    )
    let outcome: boolean | undefined
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1').then((value) => {
      outcome = value
    })
    await drawn.settle()
    expect(outcome).toBe(true)
    await opening
  } finally {
    drawn.close()
  }
})
it('does not fall back after an ambiguous layout transport failure', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  const rpc = vi.spyOn(RuntimeRpcCall, 'callRuntimeRpc')
  try {
    rpc.mockRejectedValueOnce(new Error('connection lost'))
    expect(await openDroppedMarkdownPreview(store.getState, file, 'wt-1')).toBe(true)
  } finally {
    rpc.mockRestore()
    drawn.close()
  }
})

it('honors a definitive refusal after the former drop deadline', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    layoutApplyTestTransport.answerWith('pending')
    vi.useFakeTimers()
    let outcome: boolean | undefined
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1').then((value) => {
      outcome = value
      return value
    })
    await vi.advanceTimersByTimeAsync(12_000)
    expect(outcome).toBeUndefined()
    layoutApplyTestTransport.answerPending({ ok: false, code: 'invalid_params' })
    expect(await opening).toBe(false)
  } finally {
    vi.useRealTimers()
    drawn.close()
  }
})

it('consumes an ambiguous transport failure and retires the pending tab', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  const rpc = vi.spyOn(RuntimeRpcCall, 'callRuntimeRpc')
  const { id } = resolveMarkdownPreviewTarget(store.getState(), file, null)
  try {
    rpc.mockRejectedValueOnce(new Error('connection lost'))
    expect(await openDroppedMarkdownPreview(store.getState, file, 'wt-1')).toBe(true)
    expect(hasPendingEntityTab('wt-1', id)).toBe(false)
  } finally {
    rpc.mockRestore()
    drawn.close()
  }
})

it.each([true, false])(
  'decides a deferred compatibility draw by its outcome (%s)',
  async (draws) => {
    const store = createEditorTabsStore()
    const drawn = await drawTabsFromMain(store)
    const owner = vi.spyOn(ResolveOwner, 'runtimeEnvironmentIdForWorkspaceOwner')
    try {
      if (!draws) {
        store.setState({ createUnifiedTab: vi.fn().mockReturnValue(undefined) })
      }
      layoutApplyTestTransport.answerWith('pending')
      const decisions: string[] = []
      store.getState().openMarkdownPreview(file, {
        placementWorkspaceId: 'wt-1',
        onPlacementDecision: (decision) => decisions.push(decision)
      })
      expect(decisions).toEqual([])
      owner.mockReturnValue({ kind: 'ambiguous' })
      layoutApplyTestTransport.answerPending({ ok: false, code: 'host_not_owned' })
      await drawn.settle()
      expect(decisions).toEqual([draws ? 'accepted' : 'refused'])
      expect(Boolean(store.getState().unifiedTabsByWorktree['wt-1']?.length)).toBe(draws)
    } finally {
      owner.mockRestore()
      drawn.close()
    }
  }
)

it('consumes a retired pending placement and ignores its late compatibility reply', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  const owner = vi.spyOn(ResolveOwner, 'runtimeEnvironmentIdForWorkspaceOwner')
  const { id } = resolveMarkdownPreviewTarget(store.getState(), file, null)
  try {
    layoutApplyTestTransport.answerWith('pending')
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    expect(hasPendingEntityTab('wt-1', id)).toBe(true)
    retirePendingWorkspaceTabs(new Set(['wt-1']), new Set())
    expect(await opening).toBe(true)
    expect(hasPendingEntityTab('wt-1', id)).toBe(false)
    owner.mockReturnValue({ kind: 'ambiguous' })
    layoutApplyTestTransport.answerPending({ ok: false, code: 'host_not_owned' })
    await drawn.settle()
    expect(store.getState().unifiedTabsByWorktree['wt-1'] ?? []).toEqual([])
  } finally {
    owner.mockRestore()
    drawn.close()
  }
})
