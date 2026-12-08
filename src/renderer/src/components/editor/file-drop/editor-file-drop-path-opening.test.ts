import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditorFileDropContext } from './editor-file-drop-ownership'

const mocks = vi.hoisted(() => ({
  openMarkdownPreview: vi.fn(),
  setActiveTabType: vi.fn(),
  statUserOpenedPath: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      openFile: vi.fn(),
      openMarkdownPreview: mocks.openMarkdownPreview,
      setActiveTabType: mocks.setActiveTabType
    })
  }
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: mocks.statUserOpenedPath
}))

import { openEditorFileDropPaths } from './editor-file-drop-path-opening'

const context: EditorFileDropContext = {
  fileContext: {
    target: { kind: 'local' },
    worktreeId: 'workspace-a',
    worktreePath: 'C:/source',
    expectedExecutionHostId: 'local'
  },
  worktreePath: 'C:/source'
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.statUserOpenedPath.mockResolvedValue({
    isDirectory: false,
    isFile: true,
    escapesWorktree: false
  })
})

describe('openEditorFileDropPaths', () => {
  it('opens a regular Markdown file in the preview', async () => {
    const openPreview = {
      worktreeId: 'workspace-b',
      markdownPreview: {
        runtimeEnvironmentId: null,
        expectedExecutionHostId: 'local' as const,
        isCurrent: () => true
      }
    }

    await openEditorFileDropPaths(context, openPreview, {
      paths: ['C:/source/regular.md'],
      clientLocalPaths: true,
      isCurrent: () => true
    })

    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
  })

  it.each([
    {
      name: 'a FIFO-shaped special file',
      stat: { isDirectory: false, isFile: false, escapesWorktree: false }
    },
    {
      name: 'a file from an older paired host without isFile',
      stat: { isDirectory: false, escapesWorktree: false }
    }
  ])('routes the complete mixed batch to the terminal for $name', async ({ stat }) => {
    const paths = ['C:/source/regular.md', 'C:/source/special.md']
    const isCurrent = () => true
    const onIneligible = vi.fn()
    mocks.statUserOpenedPath.mockImplementation(async (_context: unknown, path: string) =>
      path.endsWith('/special.md')
        ? stat
        : { isDirectory: false, isFile: true, escapesWorktree: false }
    )

    await openEditorFileDropPaths(
      context,
      {
        worktreeId: 'workspace-b',
        markdownPreview: {
          runtimeEnvironmentId: null,
          expectedExecutionHostId: 'local',
          isCurrent
        }
      },
      { paths, clientLocalPaths: true, isCurrent, onIneligible }
    )

    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(onIneligible).toHaveBeenCalledWith({ kind: 'source-paths', paths, isCurrent })
  })

  it('cancels if freshness changes after preflight and before the first preview publication', async () => {
    let freshnessChecks = 0
    const isCurrent = () => ++freshnessChecks < 5
    const onIneligible = vi.fn()

    await openEditorFileDropPaths(
      context,
      {
        worktreeId: 'workspace-b',
        markdownPreview: {
          runtimeEnvironmentId: null,
          expectedExecutionHostId: 'local',
          isCurrent
        }
      },
      { paths: ['C:/source/first.MD'], clientLocalPaths: true, isCurrent, onIneligible }
    )

    expect(freshnessChecks).toBe(5)
    expect(mocks.statUserOpenedPath).toHaveBeenCalledTimes(1)
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(onIneligible).not.toHaveBeenCalled()
  })
})
