import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { createNativeChatFileLinkExistence } from './native-chat-file-link-existence'

describe('createNativeChatFileLinkExistence', () => {
  const initialRepos = useAppStore.getState().repos
  const initialWorktreesByRepo = useAppStore.getState().worktreesByRepo

  afterEach(() => {
    useAppStore.setState({ repos: initialRepos, worktreesByRepo: initialWorktreesByRepo })
  })

  it('never probes local disk for paired-host paths outside worktreePath (such as taskFolderRoot siblings)', () => {
    const pathExists = vi.fn(async () => true)
    const existence = createNativeChatFileLinkExistence(
      {
        cwd: '/remote/task',
        worktreeId: 'wt-1',
        worktreePath: '/remote/task/orca',
        runtimeEnvironmentId: 'env-1',
        connectionId: null
      },
      pathExists
    )
    const watcher = existence.watch()
    const [outsideLink] = extractTerminalFileLinks('mobile-chat-review/grouping.html')
    const [insideLink] = extractTerminalFileLinks('orca/src/index.ts')

    expect(watcher.getSnapshot().check(outsideLink)).toBe(false)
    expect(pathExists).not.toHaveBeenCalled()

    watcher.getSnapshot().check(insideLink)
    expect(pathExists).toHaveBeenCalledTimes(1)
    expect(pathExists).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: 'environment', environmentId: 'env-1' },
        worktreeId: 'wt-1',
        worktreePath: '/remote/task/orca'
      }),
      '/remote/task/orca/src/index.ts',
      true
    )
  })

  it('probes local paths resolved from taskFolderRoot on the local host', () => {
    useAppStore.setState({
      repos: [
        {
          id: 'repo-1',
          path: '/local/task/orca',
          displayName: 'orca',
          badgeColor: '#000000',
          addedAt: 0
        }
      ],
      worktreesByRepo: {
        'repo-1': [
          {
            id: 'repo-1::/local/task/orca',
            repoId: 'repo-1',
            path: '/local/task/orca',
            head: 'abc123',
            branch: 'refs/heads/feat',
            isBare: false,
            isMainWorktree: false,
            displayName: 'task',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            taskFolderRoot: '/local/task'
          }
        ]
      }
    })
    const pathExists = vi.fn(async () => true)
    const existence = createNativeChatFileLinkExistence(
      {
        cwd: '/local/task',
        worktreeId: 'repo-1::/local/task/orca',
        worktreePath: '/local/task/orca',
        runtimeEnvironmentId: null,
        connectionId: null
      },
      pathExists
    )
    const watcher = existence.watch()
    const [link] = extractTerminalFileLinks('mobile-chat-review/grouping.html')

    watcher.getSnapshot().check(link)
    expect(pathExists).toHaveBeenCalledTimes(1)
    expect(pathExists).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: 'local' },
        worktreeId: 'repo-1::/local/task/orca',
        worktreePath: '/local/task/orca'
      }),
      '/local/task/mobile-chat-review/grouping.html',
      false
    )
  })
})
