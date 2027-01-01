import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { composeWorktreeId } from '#shared/worktree/id'
import { captureDictationContext } from './dictation-context'

const initialState = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initialState, true)
})

describe('captureDictationContext execution host scoping', () => {
  it('omits remote worktreePath and openFilePaths when the active workspace runs on an SSH or runtime host', () => {
    const remotePath = '/srv/projects/api'
    const remoteWorktreeId = composeWorktreeId('repo-remote', remotePath)
    useAppStore.setState({
      activeWorktreeId: remoteWorktreeId,
      activeRepoId: 'repo-remote',
      activeWorkspaceExecutionHostId: 'ssh:prod-box',
      repos: [
        {
          id: 'repo-remote',
          path: remotePath,
          displayName: 'Remote API',
          badgeColor: '#000',
          addedAt: 1,
          executionHostId: 'ssh:prod-box',
          dictationTerms: [{ term: 'ProdCluster', heardAs: 'prod cluster' }]
        }
      ],
      openFiles: [
        {
          id: 'f1',
          filePath: `${remotePath}/src/index.ts`,
          relativePath: 'src/index.ts',
          worktreeId: remoteWorktreeId,
          language: 'typescript',
          isDirty: false,
          mode: 'edit'
        }
      ],
      activeFileId: 'f1',
      tabsByWorktree: {
        [remoteWorktreeId]: [
          {
            id: 'tab-1',
            ptyId: null,
            worktreeId: remoteWorktreeId,
            title: 'Fix RemoteRouter latency',
            customTitle: null,
            color: null,
            createdAt: 1,
            sortOrder: 0
          }
        ]
      },
      activeTabId: 'tab-1'
    })

    const context = captureDictationContext()
    expect(context.worktreeId).toBe(remoteWorktreeId)
    expect(context.executionHostId).toBe('ssh:prod-box')
    expect(context.worktreePath).toBeUndefined()
    expect(context.openFilePaths).toBeUndefined()
    expect(context.openFileRelativePaths).toEqual(['src/index.ts'])
    expect(context.repoTerms).toEqual([{ term: 'ProdCluster', heardAs: 'prod cluster' }])
    expect(context.conversationTerms).toEqual(['RemoteRouter'])
  })

  it('includes local worktreePath and local openFilePaths for local workspaces', () => {
    const localPath = '/Users/dev/app'
    const localWorktreeId = composeWorktreeId('repo-local', localPath)
    useAppStore.setState({
      activeWorktreeId: localWorktreeId,
      activeRepoId: 'repo-local',
      activeWorkspaceExecutionHostId: 'local',
      repos: [
        {
          id: 'repo-local',
          path: localPath,
          displayName: 'Local App',
          badgeColor: '#000',
          addedAt: 1
        }
      ],
      openFiles: [
        {
          id: 'f1',
          filePath: `${localPath}/src/audio.ts`,
          relativePath: 'src/audio.ts',
          worktreeId: localWorktreeId,
          language: 'typescript',
          isDirty: false,
          mode: 'edit'
        },
        {
          id: 'f2',
          filePath: '/remote/leak.ts',
          relativePath: 'leak.ts',
          worktreeId: localWorktreeId,
          language: 'typescript',
          isDirty: false,
          mode: 'edit',
          externalSshTargetId: 'ssh-box'
        }
      ],
      activeFileId: 'f1'
    })

    const context = captureDictationContext()
    expect(context.executionHostId).toBe('local')
    expect(context.worktreePath).toBe(localPath)
    expect(context.openFilePaths).toEqual([`${localPath}/src/audio.ts`])
  })
})
