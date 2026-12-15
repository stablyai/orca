// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import {
  clearSelfWrite,
  recordSelfWrite
} from '@/components/editor/external-changes/editor-self-write-registry'
import {
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  type EditorPathMutationTarget
} from '@/components/editor/autosave/editor-autosave'
import {
  buildEditorExternalWatchEventHandler,
  EXTERNAL_MUTATION_DEBOUNCE_MS
} from './editor-external-watch-event-reconciliation'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'

const initial = useAppStore.getState()

const makeDocFile = (
  overrides: Partial<OpenFile> & Pick<OpenFile, 'id' | 'filePath' | 'worktreeId'>
): OpenFile => ({
  relativePath: overrides.filePath,
  language: 'markdown',
  isDirty: false,
  mode: 'edit',
  ...overrides
})

describe('local document watch reconciliation and access', () => {
  const readFile = vi.fn()
  const pathExists = vi.fn()
  const pathsExist = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        fs: { readFile, pathExists, pathsExist }
      }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    useAppStore.setState(initial, true)
  })

  it('debounces equal basenames independently, verifies self-writes and dirty drafts with access, and probes deletion via pathExists', async () => {
    const wt = makeWorktree({ id: 'wt-1', repoId: 'r1', path: '/repo' })
    const docA = '/dir-a/notes.md'
    const docB = '/dir-b/notes.md'
    const dirtyDoc = '/outside/draft.md'
    const selfDoc = '/outside/self.md'

    useAppStore.setState({
      repos: [{ id: 'r1', path: '/repo', displayName: 'r1', badgeColor: '#000', addedAt: 0 }],
      worktreesByRepo: { r1: [wt] },
      activeWorktreeId: 'wt-1',
      openFiles: [
        makeDocFile({ id: 'f-a', worktreeId: 'wt-1', filePath: docA }),
        makeDocFile({ id: 'f-b', worktreeId: 'wt-1', filePath: docB }),
        makeDocFile({
          id: 'f-dirty',
          worktreeId: 'wt-1',
          filePath: dirtyDoc,
          isDirty: true,
          lastKnownDiskSignature: getDiskBaselineSignature('before')
        }),
        makeDocFile({ id: 'f-self', worktreeId: 'wt-1', filePath: selfDoc })
      ]
    })

    const targetMap = new Map<string, EditorExternalWatchTarget>()
    for (const documentPath of [docA, docB, dirtyDoc, selfDoc]) {
      targetMap.set(documentPath, {
        documentPath,
        worktreePath: documentPath.slice(0, documentPath.lastIndexOf('/')),
        worktreeId: 'wt-1',
        connectionId: undefined,
        runtimeEnvironmentId: null,
        access: { kind: 'user-file' }
      })
    }
    const editorEvents: EditorPathMutationTarget[] = []
    const onEditor = (event: Event) =>
      event instanceof CustomEvent && editorEvents.push(event.detail)
    window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, onEditor)

    const { handleFsChanged, dispose } = buildEditorExternalWatchEventHandler(
      (_wtPath, _runtime, _conn, documentPath) =>
        documentPath ? targetMap.get(documentPath) : undefined
    )

    // 1. Two files with equal basenames debounce independently.
    handleFsChanged({
      worktreePath: '/dir-a',
      documentPath: docA,
      events: [{ kind: 'update', absolutePath: docA, isDirectory: false }]
    })
    handleFsChanged({
      worktreePath: '/dir-b',
      documentPath: docB,
      events: [{ kind: 'update', absolutePath: docB, isDirectory: false }]
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(editorEvents.map((e) => e.documentPath).sort()).toEqual([docA, docB])
    editorEvents.length = 0

    // 2. Self-write echo is suppressed while external content differences reload (using user-file access).
    recordSelfWrite(selfDoc, 'same-content', null)
    readFile.mockResolvedValueOnce({ content: 'same-content', isBinary: false })
    handleFsChanged({
      worktreePath: '/outside',
      documentPath: selfDoc,
      events: [{ kind: 'update', absolutePath: selfDoc, isDirectory: false }]
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(editorEvents).toHaveLength(0)
    expect(readFile).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: selfDoc, access: { kind: 'user-file' } })
    )

    readFile.mockResolvedValueOnce({ content: 'agent-rewrote', isBinary: false })
    handleFsChanged({
      worktreePath: '/outside',
      documentPath: selfDoc,
      events: [{ kind: 'update', absolutePath: selfDoc, isDirectory: false }]
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(editorEvents.map((e) => e.documentPath)).toEqual([selfDoc])
    clearSelfWrite(selfDoc, undefined)
    editorEvents.length = 0

    // 3. Dirty draft survives external write and marks changed on disk via access-scoped read.
    readFile.mockResolvedValueOnce({ content: 'external-change', isBinary: false })
    handleFsChanged({
      worktreePath: '/outside',
      documentPath: dirtyDoc,
      events: [{ kind: 'update', absolutePath: dirtyDoc, isDirectory: false }]
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(useAppStore.getState().openFiles.find((f) => f.id === 'f-dirty')?.externalMutation).toBe(
      'changed'
    )
    expect(useAppStore.getState().openFiles.find((f) => f.id === 'f-dirty')?.isDirty).toBe(true)
    expect(editorEvents).toHaveLength(0)

    // 4. Document overflow probes only that file with fs.pathExists + access (never pathsExist);
    // indeterminate errors do not mark deleted, confirmed absence does.
    pathExists.mockRejectedValueOnce(new Error('transient'))
    handleFsChanged({
      worktreePath: '/dir-a',
      documentPath: docA,
      resync: true,
      events: [{ kind: 'overflow', absolutePath: docA }]
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(pathsExist).not.toHaveBeenCalled()
    expect(pathExists).toHaveBeenCalledWith({ filePath: docA, access: { kind: 'user-file' } })
    expect(
      useAppStore.getState().openFiles.find((f) => f.id === 'f-a')?.externalMutation
    ).toBeUndefined()

    pathExists.mockResolvedValueOnce(false)
    handleFsChanged({
      worktreePath: '/dir-a',
      documentPath: docA,
      resync: true,
      events: [{ kind: 'overflow', absolutePath: docA }]
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(useAppStore.getState().openFiles.find((f) => f.id === 'f-a')?.externalMutation).toBe(
      'deleted'
    )

    // 5. Live delete debounce marks deleted unless recreated first.
    handleFsChanged({
      worktreePath: '/dir-b',
      documentPath: docB,
      events: [{ kind: 'delete', absolutePath: docB }]
    })
    await vi.advanceTimersByTimeAsync(EXTERNAL_MUTATION_DEBOUNCE_MS + 10)
    expect(useAppStore.getState().openFiles.find((f) => f.id === 'f-b')?.externalMutation).toBe(
      'deleted'
    )

    dispose()
    window.removeEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, onEditor)
  })

  it('prevents workspace overflow and resync from clobbering outside, ignored-dir, and client-local read-only tabs', async () => {
    const wt = makeWorktree({ id: 'wt-1', repoId: 'r1', path: '/repo' })
    const sshWt = makeWorktree({
      id: 'wt-ssh',
      repoId: 'r-ssh',
      path: '/remote/repo',
      hostId: 'ssh:c1'
    })
    const outsideDeleted = makeDocFile({
      id: 'f-out-del',
      worktreeId: 'wt-1',
      filePath: '/outside/gone.md',
      externalMutation: 'deleted'
    })
    const ignoredDeleted = makeDocFile({
      id: 'f-ign-del',
      worktreeId: 'wt-1',
      filePath: '/repo/node_modules/pkg/index.js',
      relativePath: 'node_modules/pkg/index.js',
      externalMutation: 'deleted'
    })
    const inRepoClean = makeDocFile({
      id: 'f-in-repo',
      worktreeId: 'wt-1',
      filePath: '/repo/src/app.ts',
      relativePath: 'src/app.ts'
    })
    const roOnSsh = makeDocFile({
      id: 'f-ro-ssh',
      worktreeId: 'wt-ssh',
      filePath: '/vault/log.md',
      relativePath: '/vault/log.md',
      readOnly: true,
      externalMutation: 'deleted'
    })

    useAppStore.setState({
      repos: [
        { id: 'r1', path: '/repo', displayName: 'r1', badgeColor: '#000', addedAt: 0 },
        {
          id: 'r-ssh',
          path: '/remote/repo',
          displayName: 'r-ssh',
          badgeColor: '#000',
          addedAt: 0,
          connectionId: 'c1',
          executionHostId: 'ssh:c1'
        }
      ],
      worktreesByRepo: { r1: [wt], 'r-ssh': [sshWt] },
      activeWorktreeId: 'wt-1',
      openFiles: [outsideDeleted, ignoredDeleted, inRepoClean, roOnSsh]
    })

    pathsExist.mockResolvedValue([{ exists: true }])
    const repoTarget: EditorExternalWatchTarget = {
      worktreeId: 'wt-1',
      worktreePath: '/repo',
      connectionId: undefined,
      runtimeEnvironmentId: null
    }
    const sshTarget: EditorExternalWatchTarget = {
      worktreeId: 'wt-ssh',
      worktreePath: '/remote/repo',
      connectionId: 'c1',
      runtimeEnvironmentId: null
    }
    const { handleFsChanged, dispose } = buildEditorExternalWatchEventHandler((wtPath) =>
      wtPath === '/remote/repo' ? sshTarget : repoTarget
    )

    // Both reconnect resync and event-storm overflow on /repo must only probe /repo/src/app.ts.
    handleFsChanged({
      worktreePath: '/repo',
      resync: true,
      events: [{ kind: 'overflow', absolutePath: '/repo' }]
    })
    handleFsChanged({
      worktreePath: '/repo',
      events: [{ kind: 'overflow', absolutePath: '/repo' }]
    })
    handleFsChanged({
      worktreePath: '/remote/repo',
      connectionId: 'c1',
      resync: true,
      events: [{ kind: 'overflow', absolutePath: '/remote/repo' }]
    })
    await vi.advanceTimersByTimeAsync(100)

    expect(pathsExist).toHaveBeenCalledTimes(1)
    expect(pathsExist).toHaveBeenCalledWith({
      filePaths: ['/repo/src/app.ts'],
      connectionId: undefined
    })
    const byId = new Map(useAppStore.getState().openFiles.map((f) => [f.id, f]))
    expect(byId.get('f-out-del')?.externalMutation).toBe('deleted')
    expect(byId.get('f-ign-del')?.externalMutation).toBe('deleted')
    expect(byId.get('f-ro-ssh')?.externalMutation).toBe('deleted')

    dispose()
  })
})
