// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useAppStore } from '@/store/index'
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

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

it.each(['answered', 'failed'])(
  'loads a restored file whose first read %s after its server connected anew',
  async (outcome) => {
    const id = `tab-${outcome}`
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
      runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
      runtimeEnvironmentCatalogHydrated: true,
      openFiles: [
        {
          id,
          filePath: '/srv/a.txt',
          relativePath: 'a.txt',
          worktreeId: WS,
          language: 'plaintext',
          mode: 'edit',
          isDirty: true,
          runtimeEnvironmentId: 'server'
        }
      ],
      editorDrafts: { [id]: 'typed' }
    })
    reads.length = 0
    const { result, unmount } = renderHook(() => {
      const openFiles = useAppStore((state) => state.openFiles)
      return useEditorPanelContentState({
        activeFile: openFiles[0] ?? null,
        isChangesMode: false,
        openFiles,
        gitStatusEntries: undefined,
        editorViewMode: {}
      })
    })
    await vi.waitFor(() => expect(reads).toHaveLength(1))

    advanceRuntimeEnvironmentConnectionGeneration('server')
    await act(async () => {
      if (outcome === 'answered') {
        reads[0]!.answer.resolve({ content: 'from the old connection', isBinary: false })
      } else {
        reads[0]!.answer.reject(new Error('the connection was replaced'))
      }
    })
    await vi.waitFor(() => expect(reads).toHaveLength(2))
    expect(reads[1]!.wakeWslDistro).toBeFalsy()
    await act(async () => reads[1]!.answer.resolve({ content: 'on disk', isBinary: false }))
    expect(result.current.fileContents[id]?.content).toBe('on disk')
    unmount()
  }
)
