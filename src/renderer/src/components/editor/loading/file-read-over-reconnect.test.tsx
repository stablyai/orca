// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  seedCachedDiffContents,
  seedCachedFileContents,
  syncEditorPanelContentCache
} from './editor-panel-content-cache'
import type { DiffContent, FileContent } from './editor-panel-content-types'
import { useEditorPanelContentState } from './useEditorPanelContentState'

type Read = PromiseWithResolvers<{ content: string; isBinary: boolean }>
const reads = vi.hoisted((): { wakeWslDistro?: boolean; answer: Read }[] => [])
vi.mock('../csv/preview/csv-file-content', async (original) => ({
  ...(await original<object>()),
  readEditorCsvFileContent: ({ wakeWslDistro }: { wakeWslDistro?: boolean }) => {
    const answer: Read = Promise.withResolvers()
    reads.push({ wakeWslDistro, answer })
    return answer.promise
  }
}))

const HOST = 'runtime:server'
const WS = 'repo::/srv'
let tabs = 0
let fileId = ''
const LATER = 60_000

function pairing(
  pairingRevision: number,
  hostKeyFingerprint: string | undefined = 'key'
): PublicKnownRuntimeEnvironment {
  return {
    ...runtimeEnvironment('server', 'r1', 1),
    pairingRevision,
    hostKeyFingerprint,
    orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
  }
}

const pair = (environment: PublicKnownRuntimeEnvironment) =>
  act(async () => useAppStore.getState().setRuntimeEnvironments([environment]))

const answer = (read: number, content: string | Error) =>
  act(async () => {
    if (content instanceof Error) {
      reads[read]!.answer.reject(content)
    } else {
      reads[read]!.answer.resolve({ content, isBinary: false })
    }
    await vi.advanceTimersByTimeAsync(0)
  })

const wslHost = (state: WslHostStatus['state']) =>
  act(async () =>
    useAppStore.setState({
      wslHostStatuses: {
        server: { environmentId: 'server', distro: 'Ubuntu', state, detail: null }
      }
    })
  )

async function restoreFile() {
  const view = renderHook(
    ({ isVisible, activeId }: { isVisible: boolean; activeId: string }) => {
      const openFiles = useAppStore((state) => state.openFiles)
      return useEditorPanelContentState({
        activeFile: openFiles.find(({ id }) => id === activeId) ?? null,
        isVisible,
        isChangesMode: false,
        openFiles,
        gitStatusEntries: undefined,
        editorViewMode: {}
      })
    },
    { initialProps: { isVisible: true, activeId: fileId } }
  )
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(reads).toHaveLength(1)
  return Object.assign((id = fileId) => view.result.current.fileContents[id], {
    show: (isVisible: boolean, activeId = fileId) =>
      act(async () => view.rerender({ isVisible, activeId }))
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  reads.length = 0
  // Loaded contents are cached by tab id.
  fileId = `tab-${++tabs}`
  useAppStore.setState({
    repos: [
      {
        id: 'repo',
        path: '/repo',
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0,
        executionHostId: HOST
      }
    ],
    worktreesByRepo: {
      repo: [makeWorktree({ id: WS, repoId: 'repo', path: '/srv', hostId: HOST })]
    },
    runtimeEnvironmentCatalogHydrated: true,
    openFiles: [
      {
        id: fileId,
        filePath: '/srv/a.txt',
        relativePath: 'a.txt',
        worktreeId: WS,
        language: 'plaintext',
        mode: 'edit',
        isDirty: true,
        runtimeEnvironmentId: 'server'
      }
    ],
    editorDrafts: { [fileId]: 'typed' }
  })
  useAppStore.getState().setRuntimeEnvironments([pairing(1)])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.getState().setRuntimeEnvironments([])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  ['answered', 'from the old pairing'],
  ['failed', new Error('the connection was replaced')]
])(
  'loads a restored file whose reads %s after its server was paired anew, twice',
  async (_, old) => {
    const content = await restoreFile()
    await pair(pairing(2))
    await answer(0, old)
    await pair(pairing(3))
    await answer(1, old)
    expect(reads.slice(1).map((read) => Boolean(read.wakeWslDistro))).toEqual([false, false])
    await answer(2, 'on disk')
    expect(content()?.content).toBe('on disk')
    expect(useAppStore.getState().editorDrafts[fileId]).toBe('typed')
  }
)

it('says the host is unreachable when its connection never settles', async () => {
  const content = await restoreFile()
  for (let read = 0; read < 20 && !content(); read++) {
    await pair(pairing(read + 2))
    await answer(read, 'from the old pairing')
  }
  expect(content()?.loadError).toContain("Couldn't reach the remote host")
})

it('reads again once a new pairing is proven to be the same host, after the retries ran out', async () => {
  const content = await restoreFile()
  await pair({ ...pairing(2), hostKeyFingerprint: undefined })
  await answer(0, 'from the old pairing')
  await act(() => vi.advanceTimersByTimeAsync(LATER))
  expect(content()?.loadError).toBeDefined()
  expect(reads).toHaveLength(1)

  await pair(pairing(2))
  await act(() => vi.advanceTimersByTimeAsync(0))
  await answer(1, 'on disk')
  expect(content()?.content).toBe('on disk')
})

it('waits for a starting WSL host to be ready, although it is paired anew before that', async () => {
  await wslHost('distro-stopped')
  const content = await restoreFile()
  await answer(0, new Error('Ubuntu is stopped'))
  await act(() => vi.advanceTimersByTimeAsync(LATER))
  for (let read = 1; read < reads.length; read++) {
    await answer(read, new Error('Ubuntu is stopped'))
    await act(() => vi.advanceTimersByTimeAsync(LATER))
  }
  const before = reads.length

  await wslHost('connecting')
  await pair(pairing(2))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(reads).toHaveLength(before)
  expect(content()?.loadError).toBe('Ubuntu is stopped')

  await wslHost('ready')
  await act(() => vi.advanceTimersByTimeAsync(0))
  await answer(before, 'on disk')
  expect(content()?.content).toBe('on disk')
})

it('reads a failed file once when shown again, if its host became ready while hidden', async () => {
  await wslHost('distro-stopped')
  const content = await restoreFile()
  for (let read = 0; read < reads.length; read++) {
    await answer(read, new Error('Ubuntu is stopped'))
    await act(() => vi.advanceTimersByTimeAsync(LATER))
  }
  const before = reads.length
  await content.show(false)
  await wslHost('reconnecting')
  await wslHost('ready')
  await wslHost('distro-stopped')
  await content.show(true)
  await act(() => vi.advanceTimersByTimeAsync(LATER))
  expect(reads).toHaveLength(before)

  await content.show(false)
  await wslHost('ready')
  expect(reads).toHaveLength(before)
  await content.show(true)
  await act(() => vi.advanceTimersByTimeAsync(LATER))
  expect(reads).toHaveLength(before + 1)
  await answer(before, 'on disk')
  await content.show(false)
  await content.show(true)
  expect(reads).toHaveLength(before + 1)
  expect(content()?.content).toBe('on disk')
  expect(useAppStore.getState().editorDrafts[fileId]).toBe('typed')
})

it.each([
  ['failed too', new Error('Ubuntu is stopped')],
  ['is loaded', 'on disk']
])(
  'reads another failed file opened from a hidden editor whose active file %s',
  async (_, active) => {
    await wslHost('distro-stopped')
    const other = `${fileId}-other`
    useAppStore.setState(({ openFiles }) => ({
      openFiles: [
        ...openFiles,
        { ...openFiles[0]!, id: other, filePath: '/srv/b.txt', relativePath: 'b.txt' }
      ]
    }))
    const content = await restoreFile()
    await answer(0, active)
    await content.show(true, other)
    for (let read = 1; read < reads.length; read++) {
      await answer(read, new Error('Ubuntu is stopped'))
      await act(() => vi.advanceTimersByTimeAsync(LATER))
    }
    const before = reads.length
    await content.show(true)
    await content.show(false)
    await wslHost('ready')
    expect(reads).toHaveLength(before)

    await content.show(true, other)
    await act(() => vi.advanceTimersByTimeAsync(LATER))
    expect(reads).toHaveLength(before + 1)
    await answer(before, 'on disk')
    expect(content(other)?.content).toBe('on disk')
  }
)

it.each([
  ['its tab', () => useAppStore.getState().setActiveFile(fileId)],
  [
    'it in the file list',
    () =>
      useAppStore.getState().openFile({
        filePath: '/srv/a.txt',
        relativePath: 'a.txt',
        worktreeId: WS,
        language: 'plaintext',
        mode: 'edit',
        runtimeEnvironmentId: 'server'
      })
  ]
])('reads a file that failed to load again on a click on %s', async (_, click) => {
  const content = await restoreFile()
  for (let read = 0; read < reads.length; read++) {
    await answer(read, new Error('offline'))
    await act(() => vi.advanceTimersByTimeAsync(LATER))
  }
  expect(content()?.loadError).toBe('offline')

  const before = reads.length
  await act(async () => click())
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(reads).toHaveLength(before + 1)
  expect(reads[before]!.wakeWslDistro).toBe(true)
  await answer(before, 'on disk')
  expect(content()?.content).toBe('on disk')
})

// Data loss: the disk text replaced typing a rich view had not handed over yet.
it('keeps Markdown typing one of two views still holds when a read lands', async () => {
  fileId += '-note'
  useAppStore.setState(({ openFiles }) => ({
    openFiles: [
      {
        ...openFiles[0]!,
        id: fileId,
        language: 'markdown',
        isDirty: false,
        lastKnownDiskSignature: getDiskBaselineSignature('saved')
      }
    ],
    editorDrafts: {}
  }))
  await restoreFile()
  useAppStore.getState().markFileDirty(fileId, true)
  const views = [
    registerPendingEditorFlush(fileId, () =>
      useAppStore.getState().setEditorDraft(fileId, 'saved, typed')
    ),
    registerPendingEditorFlush(fileId, () => {})
  ]
  await answer(0, 'written by an agent')
  views.forEach((unregister) => unregister())
  expect(useAppStore.getState().editorDrafts[fileId]).toBe('saved, typed')
  expect(useAppStore.getState().openFiles[0]).toMatchObject({
    isDirty: true,
    externalMutation: 'changed'
  })
})

it('preserves shared cache LRU order and ignores unchanged hook entries across split updates', async () => {
  const makeTab = (id: string, mode: OpenFile['mode'] = 'edit'): OpenFile => ({
    id,
    filePath: `/srv/${id}.txt`,
    relativePath: `${id}.txt`,
    worktreeId: WS,
    language: 'plaintext',
    mode,
    isDirty: false,
    runtimeEnvironmentId: 'server'
  })
  const fileTabs = Array.from({ length: 9 }, (_, i) => makeTab(`cache-f${i + 1}`))
  const diffTabs = Array.from({ length: 8 }, (_, i) => makeTab(`cache-d${i + 1}`, 'diff'))
  const allTabs = [...fileTabs, ...diffTabs]
  const initialFiles: Record<string, FileContent> = {}
  for (let i = 0; i < 8; i++) {
    initialFiles[fileTabs[i]!.id] = { content: 'a'.repeat(500_000), isBinary: false }
  }
  const initialDiffs: Record<string, DiffContent> = {}
  for (const tab of diffTabs) {
    initialDiffs[tab.id] = {
      kind: 'text',
      originalContent: 'b'.repeat(250_000),
      modifiedContent: 'b'.repeat(250_000),
      originalIsBinary: false,
      modifiedIsBinary: false
    }
  }
  try {
    syncEditorPanelContentCache({}, {}, [])
    // Seed files older than diffs so mount re-insertion would flip LRU order (f1..f8 after d1..d8).
    syncEditorPanelContentCache(initialFiles, {}, allTabs)
    syncEditorPanelContentCache({}, initialDiffs, allTabs)
    useAppStore.setState({ openFiles: allTabs, editorDrafts: {} })

    const initialProps: { activeFile: OpenFile | null; isVisible: boolean } = {
      activeFile: null,
      isVisible: true
    }
    const view = renderHook(
      ({ activeFile, isVisible }: { activeFile: OpenFile | null; isVisible: boolean }) =>
        useEditorPanelContentState({
          activeFile,
          isVisible,
          isChangesMode: false,
          openFiles: allTabs,
          gitStatusEntries: undefined,
          editorViewMode: {}
        }),
      { initialProps }
    )

    // Loading f9 (500k) must evict oldest f1, not d1.
    await act(async () => view.rerender({ activeFile: fileTabs[8]!, isVisible: true }))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(reads).toHaveLength(1)
    await answer(0, 'x'.repeat(500_000))
    expect(Object.keys(seedCachedFileContents(fileTabs))).toEqual([
      'cache-f2',
      'cache-f3',
      'cache-f4',
      'cache-f5',
      'cache-f6',
      'cache-f7',
      'cache-f8',
      'cache-f9'
    ])
    expect(Object.keys(seedCachedDiffContents(diffTabs))).toEqual(diffTabs.map((tab) => tab.id))

    // Another panel updating f9 and d1 must not be overwritten when this panel toggles visibility.
    syncEditorPanelContentCache(
      { 'cache-f9': { content: 'u'.repeat(500_000), isBinary: false } },
      {
        'cache-d1': {
          kind: 'text',
          originalContent: 'w'.repeat(250_000),
          modifiedContent: 'w'.repeat(250_000),
          originalIsBinary: false,
          modifiedIsBinary: false
        }
      },
      allTabs
    )
    await act(async () => view.rerender({ activeFile: fileTabs[8]!, isVisible: false }))
    expect(seedCachedFileContents(fileTabs)['cache-f9']?.content[0]).toBe('u')
    expect(seedCachedDiffContents(diffTabs)['cache-d1']?.originalContent?.[0]).toBe('w')
  } finally {
    syncEditorPanelContentCache({}, {}, [])
  }
})
