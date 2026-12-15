import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditorFileDropContext } from './editor-file-drop-ownership'

const mocks = vi.hoisted(() => ({
  openMarkdownPreview: vi.fn(),
  setActiveTabType: vi.fn(),
  statUserOpenedPath: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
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
    isInsideWorkspace: true,
    escapesWorktree: false
  })
  mocks.openMarkdownPreview.mockReturnValue(true)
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

    const onAccepted = vi.fn()

    await openEditorFileDropPaths(context, openPreview, {
      paths: ['C:/source/regular.md'],
      clientLocalPaths: true,
      isCurrent: () => true,
      onAccepted
    })

    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('shows a preview refusal without routing the requested path to the terminal', async () => {
    mocks.openMarkdownPreview.mockReturnValue(false)
    const onIneligible = vi.fn()

    await openEditorFileDropPaths(
      context,
      {
        worktreeId: 'workspace-b',
        markdownPreview: {
          runtimeEnvironmentId: null,
          expectedExecutionHostId: 'local',
          isCurrent: () => true
        }
      },
      {
        paths: ['C:/source/refused.md'],
        clientLocalPaths: true,
        isCurrent: () => true,
        onIneligible
      }
    )

    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining('Could not open'))
    expect(onIneligible).not.toHaveBeenCalled()
  })

  it('shows a preview failure when the store throws without routing to the terminal', async () => {
    mocks.openMarkdownPreview.mockImplementation(() => {
      throw new Error('preview publication failed')
    })
    const onIneligible = vi.fn()

    await openEditorFileDropPaths(
      context,
      {
        worktreeId: 'workspace-b',
        markdownPreview: {
          runtimeEnvironmentId: null,
          expectedExecutionHostId: 'local',
          isCurrent: () => true
        }
      },
      {
        paths: ['C:/source/failed.md'],
        clientLocalPaths: true,
        isCurrent: () => true,
        onIneligible
      }
    )

    expect(mocks.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining('Could not open'))
    expect(onIneligible).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'a FIFO-shaped special file',
      stat: { isDirectory: false, isFile: false, isInsideWorkspace: true, escapesWorktree: false }
    },
    {
      name: 'a file from an older paired host without isFile',
      stat: { isDirectory: false, isInsideWorkspace: true, escapesWorktree: false }
    }
  ])('routes the complete mixed batch to the terminal for $name', async ({ stat }) => {
    const paths = ['C:/source/regular.md', 'C:/source/special.md']
    const isCurrent = () => true
    const onIneligible = vi.fn()
    mocks.statUserOpenedPath.mockImplementation(async (_context: unknown, path: string) =>
      path.endsWith('/special.md')
        ? stat
        : { isDirectory: false, isFile: true, isInsideWorkspace: true, escapesWorktree: false }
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

  it('cancels if freshness changes while the workspace stat is pending', async () => {
    let resolveStat!: (value: {
      isDirectory: false
      isFile: true
      isInsideWorkspace: true
      escapesWorktree: false
    }) => void
    const pendingStat = new Promise<{
      isDirectory: false
      isFile: true
      isInsideWorkspace: true
      escapesWorktree: false
    }>((resolve) => {
      resolveStat = resolve
    })
    mocks.statUserOpenedPath.mockReturnValue(pendingStat)
    let current = true
    const isCurrent = () => current
    const onIneligible = vi.fn()

    const opening = openEditorFileDropPaths(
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

    expect(mocks.statUserOpenedPath).toHaveBeenCalledTimes(1)
    current = false
    resolveStat({
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: true,
      escapesWorktree: false
    })
    await opening
    expect(mocks.openMarkdownPreview).not.toHaveBeenCalled()
    expect(onIneligible).not.toHaveBeenCalled()
  })
})
