import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { resolveLinkedFileEditorTarget } from '../../host-files/terminal-file-editor-target'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '#shared/file-access/local-file-access'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { resolveHostWorkspaceFile } from '@/lib/files/open/terminal-host-workspace-file'
import { resolveKnownWorktreeRootPathLink } from './terminal-worktree-path-link'
import { openDetectedFolder } from './terminal-folder-open'
import { openTerminalHtmlFileInBrowser } from './terminal-file-link-browser-open'
import { openLinkedFileInEditor } from './terminal-file-link-editor-open'
import {
  downloadAndOpenRemoteTerminalFile,
  downloadRemoteTerminalFile
} from './terminal-remote-file-download-open'
import { openDetectedFilePath } from './terminal-file-open-routing'

vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))
vi.mock('@/lib/files/open/terminal-host-workspace-file', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, resolveHostWorkspaceFile: vi.fn(async () => null) }
})
vi.mock('./terminal-worktree-path-link', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, resolveKnownWorktreeRootPathLink: vi.fn(() => null) }
})
vi.mock('./terminal-folder-open', () => ({ openDetectedFolder: vi.fn(async () => undefined) }))
vi.mock('./terminal-file-link-browser-open', () => ({
  openTerminalHtmlFileInBrowser: vi.fn(() => true)
}))
vi.mock('./terminal-file-link-editor-open', () => ({
  isExplicitEditorScopeKept: vi.fn(() => true),
  openLinkedFileInEditor: vi.fn(() => 'tab-1')
}))
vi.mock('./terminal-remote-file-download-open', () => ({
  downloadAndOpenRemoteTerminalFile: vi.fn(async () => true),
  downloadRemoteTerminalFile: vi.fn(async () => true),
  downloadRemoteTerminalFolder: vi.fn(async () => true)
}))

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

const initialState = useAppStore.getState()

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({
    ...initialState,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'fw-cos', name: 'CoS', folderPath: '/bots/cos' }),
      makeFolderWorkspace({
        id: 'fw-remote',
        name: 'Remote CoS',
        folderPath: '/srv/bots/cos',
        executionHostId: 'runtime:paired-studio'
      })
    ]
  })
})

afterEach(() => {
  useAppStore.setState(initialState)
})

describe('openDetectedFilePath confineTo invariants', () => {
  it('skips worktree-root switching and host cross-workspace resolution, refusing outside-worktree errors', async () => {
    vi.mocked(statUserOpenedPath).mockRejectedValue(new Error(PATH_OUTSIDE_ALLOWED_DIRECTORIES))
    const onContainmentRefused = vi.fn()
    const onOpenFailure = vi.fn()

    openDetectedFilePath('/srv/bots/cos/link.html', null, null, {
      worktreeId: 'folder:fw-remote',
      worktreePath: '/srv/bots/cos',
      runtimeEnvironmentId: 'paired-studio',
      confineTo: { worktreeId: 'folder:fw-remote', worktreePath: '/srv/bots/cos' },
      onContainmentRefused,
      onOpenFailure
    })
    await flush()

    expect(resolveKnownWorktreeRootPathLink).not.toHaveBeenCalled()
    expect(resolveHostWorkspaceFile).not.toHaveBeenCalled()
    expect(onContainmentRefused).toHaveBeenCalledWith('outside-worktree')
    expect(onOpenFailure).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
    expect(downloadRemoteTerminalFile).not.toHaveBeenCalled()
    expect(downloadAndOpenRemoteTerminalFile).not.toHaveBeenCalled()
  })

  it('refuses symlink escapes and directories before downloadOnly, folder, browser, or editor routes', async () => {
    const onContainmentRefused = vi.fn()

    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({
      isDirectory: false,
      escapesWorktree: true
    })
    openDetectedFilePath('/bots/cos/symlink.html', null, null, {
      worktreeId: 'folder:fw-cos',
      worktreePath: '/bots/cos',
      runtimeEnvironmentId: null,
      confineTo: { worktreeId: 'folder:fw-cos', worktreePath: '/bots/cos' },
      downloadOnly: true,
      onContainmentRefused
    })
    await flush()

    vi.mocked(statUserOpenedPath).mockResolvedValueOnce({
      isDirectory: true,
      escapesWorktree: false
    })
    openDetectedFilePath('/bots/cos/subdir', null, null, {
      worktreeId: 'folder:fw-cos',
      worktreePath: '/bots/cos',
      runtimeEnvironmentId: null,
      confineTo: { worktreeId: 'folder:fw-cos', worktreePath: '/bots/cos' },
      onContainmentRefused
    })
    await flush()

    expect(onContainmentRefused).toHaveBeenNthCalledWith(1, 'outside-worktree')
    expect(onContainmentRefused).toHaveBeenNthCalledWith(2, 'is-directory')
    expect(downloadRemoteTerminalFile).not.toHaveBeenCalled()
    expect(openDetectedFolder).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
  })
})

function makeOpenFile(
  overrides: Partial<OpenFile> & Pick<OpenFile, 'id' | 'filePath' | 'relativePath' | 'worktreeId'>
): OpenFile {
  return { language: 'typescript', isDirty: false, mode: 'edit', ...overrides }
}

function resolveTarget(args: {
  filePath: string
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId?: string | null
  connectionId?: string
  escapesWorktree?: boolean
  confined?: boolean
  explicitSourceGroup?: boolean
}) {
  const runtimeId = args.runtimeEnvironmentId ?? null
  return resolveLinkedFileEditorTarget({
    filePath: args.filePath,
    worktreeId: args.worktreeId,
    worktreePath: args.worktreePath,
    fileContext: {
      target: runtimeId ? { kind: 'environment', environmentId: runtimeId } : { kind: 'local' },
      worktreeId: args.worktreeId,
      worktreePath: args.worktreePath,
      ...(args.connectionId ? { connectionId: args.connectionId } : {}),
      sourceHostResolved: true
    },
    sourceRuntimeOwnerId: runtimeId,
    hostExecutionHostId: undefined,
    granted: false,
    escapesWorktree: args.escapesWorktree ?? false,
    confined: args.confined,
    explicitSourceGroup: args.explicitSourceGroup
  })
}

const ROOT = '/srv/monorepo'
const APP = `${ROOT}/packages/app`
const MONOREPO_FILE = `${APP}/index.ts`

describe('resolveLinkedFileEditorTarget nested folder sibling routing', () => {
  it('routes nested folder links to the most-specific open sibling tab on a paired runtime', () => {
    const hostId = 'runtime:paired-studio' as const
    useAppStore.setState({
      ...initialState,
      worktreesByRepo: {
        'repo-remote': [
          makeWorktree({
            id: 'wt-parent',
            repoId: 'repo-remote',
            path: '/srv/monorepo',
            hostId,
            runtimeOwnerEnvironmentId: 'paired-studio'
          })
        ]
      },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-pkgs',
          folderPath: `${ROOT}/packages`,
          executionHostId: hostId
        }),
        makeFolderWorkspace({ id: 'fw-app', folderPath: APP, executionHostId: hostId })
      ],
      openFiles: [
        makeOpenFile({
          id: 'tab-pkgs',
          filePath: MONOREPO_FILE,
          relativePath: 'app/index.ts',
          worktreeId: 'folder:fw-pkgs',
          runtimeEnvironmentId: 'paired-studio'
        }),
        makeOpenFile({
          id: 'tab-app',
          filePath: MONOREPO_FILE,
          relativePath: 'index.ts',
          worktreeId: 'folder:fw-app',
          runtimeEnvironmentId: 'paired-studio'
        })
      ]
    })

    const target = {
      filePath: MONOREPO_FILE,
      worktreeId: 'wt-parent',
      worktreePath: '/srv/monorepo',
      runtimeEnvironmentId: 'paired-studio'
    }
    expect(resolveTarget(target)).toEqual({
      worktreeId: 'folder:fw-app',
      executionHostId: hostId,
      relativePath: 'index.ts'
    })

    useAppStore.setState({ openFiles: [] })
    expect(resolveTarget(target)).toEqual({
      worktreeId: 'wt-parent',
      executionHostId: hostId,
      relativePath: 'packages/app/index.ts'
    })
  })

  it('routes a nested SSH folder file link to its open sibling tab', () => {
    useAppStore.setState({
      ...initialState,
      worktreesByRepo: {
        'repo-ssh': [
          makeWorktree({ id: 'wt-ssh', repoId: 'repo-ssh', path: ROOT, hostId: 'ssh:devbox' })
        ]
      },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-ssh-app',
          folderPath: '/srv/monorepo/packages/app',
          executionHostId: 'ssh:devbox'
        })
      ],
      openFiles: [
        makeOpenFile({
          id: 'tab-ssh-app',
          filePath: MONOREPO_FILE,
          relativePath: 'index.ts',
          worktreeId: 'folder:fw-ssh-app',
          runtimeEnvironmentId: null
        })
      ]
    })

    expect(
      resolveTarget({
        filePath: MONOREPO_FILE,
        worktreeId: 'wt-ssh',
        worktreePath: '/srv/monorepo',
        connectionId: 'devbox'
      })
    ).toEqual({
      worktreeId: 'folder:fw-ssh-app',
      executionHostId: 'ssh:devbox',
      relativePath: 'index.ts'
    })
  })

  it('matches Windows drive/slash aliases while keeping filename case differences separate', () => {
    useAppStore.setState({
      ...initialState,
      worktreesByRepo: {
        'repo-win': [
          makeWorktree({ id: 'wt-win', repoId: 'repo-win', path: 'C:\\Repo', hostId: 'ssh:winbox' })
        ],
        'repo-linux': [
          makeWorktree({
            id: 'wt-linux',
            repoId: 'repo-linux',
            path: '/srv/monorepo',
            hostId: 'ssh:linuxbox'
          })
        ]
      },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-win-app',
          folderPath: 'C:\\Repo\\Packages\\App',
          executionHostId: 'ssh:winbox'
        }),
        makeFolderWorkspace({
          id: 'fw-linux-app',
          folderPath: '/srv/monorepo/packages/app',
          executionHostId: 'ssh:linuxbox'
        })
      ],
      openFiles: [
        makeOpenFile({
          id: 'tab-win-app',
          filePath: 'C:\\Repo\\Packages\\App\\Index.ts',
          relativePath: 'Index.ts',
          worktreeId: 'folder:fw-win-app',
          runtimeEnvironmentId: null
        }),
        makeOpenFile({
          id: 'tab-linux-app',
          filePath: '/srv/monorepo/packages/app/Index.ts',
          relativePath: 'Index.ts',
          worktreeId: 'folder:fw-linux-app',
          runtimeEnvironmentId: null
        })
      ]
    })

    const winBase = { worktreeId: 'wt-win', worktreePath: 'C:\\Repo', connectionId: 'winbox' }
    expect(resolveTarget({ ...winBase, filePath: 'c:/Repo/Packages/App/Index.ts' })).toEqual({
      worktreeId: 'folder:fw-win-app',
      executionHostId: 'ssh:winbox',
      relativePath: 'Index.ts'
    })
    expect(resolveTarget({ ...winBase, filePath: 'c:/Repo/Packages/App/index.ts' })).toEqual({
      worktreeId: 'wt-win',
      executionHostId: 'ssh:winbox',
      relativePath: 'Packages/App/index.ts'
    })
    expect(
      resolveTarget({
        filePath: MONOREPO_FILE,
        worktreeId: 'wt-linux',
        worktreePath: '/srv/monorepo',
        connectionId: 'linuxbox'
      })
    ).toEqual({
      worktreeId: 'wt-linux',
      executionHostId: 'ssh:linuxbox',
      relativePath: 'packages/app/index.ts'
    })
  })

  it('guards cross-host, confineTo, explicit source group, symlinks, parents, and local', () => {
    const localTab = makeOpenFile({
      id: 'tab-local-app',
      filePath: MONOREPO_FILE,
      relativePath: 'index.ts',
      worktreeId: 'folder:fw-local-app',
      runtimeEnvironmentId: null
    })
    useAppStore.setState({
      ...initialState,
      worktreesByRepo: {
        'repo-ssh': [
          makeWorktree({ id: 'wt-ssh', repoId: 'repo-ssh', path: ROOT, hostId: 'ssh:devbox' })
        ],
        'repo-local': [
          makeWorktree({ id: 'wt-local', repoId: 'repo-local', path: ROOT, hostId: 'local' })
        ]
      },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-ssh-app',
          folderPath: '/srv/monorepo/packages/app',
          executionHostId: 'ssh:devbox'
        }),
        makeFolderWorkspace({
          id: 'fw-other-app',
          folderPath: '/srv/monorepo/packages/app',
          executionHostId: 'ssh:otherbox'
        }),
        makeFolderWorkspace({
          id: 'fw-local-app',
          folderPath: '/srv/monorepo/packages/app',
          executionHostId: 'local'
        })
      ],
      openFiles: [
        makeOpenFile({
          id: 'tab-other-host',
          filePath: MONOREPO_FILE,
          relativePath: 'index.ts',
          worktreeId: 'folder:fw-other-app',
          sourceControlOwnerHostId: 'ssh:otherbox',
          runtimeEnvironmentId: null
        }),
        localTab
      ]
    })

    const sshParent = {
      filePath: MONOREPO_FILE,
      worktreeId: 'wt-ssh',
      worktreePath: '/srv/monorepo',
      connectionId: 'devbox'
    }
    const sshInWorktree = {
      worktreeId: 'wt-ssh',
      executionHostId: 'ssh:devbox',
      relativePath: 'packages/app/index.ts'
    }
    expect(resolveTarget(sshParent)).toEqual(sshInWorktree)

    useAppStore.setState({
      openFiles: [
        makeOpenFile({
          id: 'tab-ssh-app',
          filePath: MONOREPO_FILE,
          relativePath: 'index.ts',
          worktreeId: 'folder:fw-ssh-app',
          runtimeEnvironmentId: null
        }),
        makeOpenFile({
          id: 'tab-ssh-parent',
          filePath: MONOREPO_FILE,
          relativePath: 'packages/app/index.ts',
          worktreeId: 'wt-ssh',
          runtimeEnvironmentId: null
        }),
        localTab
      ]
    })

    expect(resolveTarget({ ...sshParent, escapesWorktree: true })).toEqual({
      worktreeId: 'wt-ssh',
      executionHostId: 'ssh:devbox',
      relativePath: MONOREPO_FILE
    })
    expect(resolveTarget({ ...sshParent, confined: true })).toEqual(sshInWorktree)
    expect(resolveTarget({ ...sshParent, explicitSourceGroup: true })).toEqual(sshInWorktree)
    expect(
      resolveTarget({
        filePath: MONOREPO_FILE,
        worktreeId: 'wt-ssh-outside',
        worktreePath: '/srv/other',
        connectionId: 'devbox',
        explicitSourceGroup: true
      })
    ).toEqual({
      worktreeId: 'folder:fw-ssh-app',
      executionHostId: 'ssh:devbox',
      relativePath: 'index.ts'
    })
    expect(
      resolveTarget({
        filePath: MONOREPO_FILE,
        worktreeId: 'folder:fw-ssh-app',
        worktreePath: '/srv/monorepo/packages/app',
        connectionId: 'devbox'
      })
    ).toEqual({
      worktreeId: 'folder:fw-ssh-app',
      executionHostId: 'ssh:devbox',
      relativePath: 'index.ts'
    })
    expect(
      resolveTarget({ filePath: MONOREPO_FILE, worktreeId: 'wt-local', worktreePath: ROOT })
    ).toEqual({
      worktreeId: 'wt-local',
      executionHostId: 'local',
      relativePath: 'packages/app/index.ts'
    })
  })
})
