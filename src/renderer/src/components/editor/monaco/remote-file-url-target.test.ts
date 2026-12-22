import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { adoptEndpointRepo } from '../../../../../shared/project/catalog/endpoint-catalog-adoption'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { resolveRemoteFileUrlTarget } from './remote-file-url-target'

function folderState(folderPath: string, repoPath: string, connectionId?: string): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only these slices
  return {
    settings: null,
    runtimeEnvironments: [],
    folderWorkspaces: [{ id: 'fw', projectGroupId: 'g', folderPath, connectionId }],
    projectGroups: [{ id: 'g', parentPath: folderPath, connectionId }],
    repos: [{ id: 'r', path: repoPath, projectGroupId: 'g', connectionId }],
    worktreesByRepo: { r: [{ id: `r::${repoPath}`, repoId: 'r', path: repoPath }] },
    detectedWorktreesByRepo: {},
    sshConnectionStates: new Map(),
    sshStateByEnvironment: new Map()
  } as unknown as AppState
}

function folderFile(filePath: string, relativePath: string): OpenFile {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the file's identity is read
  return { worktreeId: folderWorkspaceKey('fw'), filePath, relativePath } as OpenFile
}

describe('resolveRemoteFileUrlTarget in a folder workspace', () => {
  it('isolates identical child paths by selected folder host and rejects ambiguity', () => {
    const state = folderState('/ws', '/ws/app')
    const file = folderFile('/ws/app/a.ts', 'app/a.ts')
    state.activeWorktreeId = file.worktreeId
    state.folderWorkspaces[0].executionHostId = 'local'
    state.folderWorkspaces = [
      ...state.folderWorkspaces,
      {
        ...state.folderWorkspaces[0],
        executionHostId: 'ssh:box',
        connectionId: 'box'
      }
    ]
    state.repos = [
      ...state.repos,
      {
        ...state.repos[0],
        id: 'other',
        executionHostId: 'ssh:box',
        connectionId: 'box'
      }
    ]
    const resolve = () =>
      resolveRemoteFileUrlTarget(
        state,
        file,
        file.relativePath,
        state.activeWorkspaceExecutionHostId ?? undefined
      )
    expect(resolve()).toBeNull()
    state.activeWorkspaceExecutionHostId = 'local'
    expect(resolve()?.git.worktreeId).toBe('r::/ws/app')
    state.activeWorkspaceExecutionHostId = 'ssh:box'
    expect(resolve()?.git.connectionId).toBe('box')
  })

  it('requires proof of the selected runtime before using an unstamped child repo', () => {
    const state = folderState('/ws', '/ws/app')
    const file = { ...folderFile('/ws/app/a.ts', 'app/a.ts'), runtimeEnvironmentId: 'demo' }
    const host = 'runtime:demo'
    state.activeWorktreeId = file.worktreeId
    state.activeWorkspaceExecutionHostId = host
    state.folderWorkspaces[0].executionHostId = host
    state.projectGroups[0].executionHostId = host
    const resolve = () => resolveRemoteFileUrlTarget(state, file, file.relativePath, host)

    // A local checkout with the same path cannot stand in for a missing runtime row.
    expect(resolve()).toBeNull()
    const target = { kind: 'environment', environmentId: 'demo' } as const
    state.repos = [adoptEndpointRepo(target, state.repos[0])]
    expect(resolve()).toMatchObject({
      git: { target, worktreeId: 'r::/ws/app' },
      relativePath: 'a.ts'
    })
  })

  it.each([
    ['/ws', '/ws/app', '/ws/app/src/a.ts'],
    // The folder and the repo can name one WSL directory through different UNC hosts.
    [
      '\\\\wsl$\\Ubuntu\\ws',
      '\\\\wsl.localhost\\Ubuntu\\ws\\app',
      '\\\\wsl$\\Ubuntu\\ws\\app\\src\\a.ts'
    ]
  ])('names the repo inside %s that holds the file', (folder, repo, filePath) => {
    const file = folderFile(filePath, 'app/src/a.ts')

    expect(resolveRemoteFileUrlTarget(folderState(folder, repo), file, file.relativePath)).toEqual({
      git: {
        target: { kind: 'local' },
        worktreeId: `r::${repo}`,
        worktreePath: repo,
        connectionId: undefined
      },
      relativePath: 'src/a.ts'
    })
  })

  it("keeps an SSH repo's connection on the request", () => {
    const state = folderState('/ws', '/ws/app', 'box')
    const file = folderFile('/ws/app/a.ts', 'app/a.ts')

    expect(resolveRemoteFileUrlTarget(state, file, file.relativePath)?.git.connectionId).toBe('box')
  })

  it('names nothing for a file outside every repo', () => {
    const state = folderState('/ws', '/ws/app')
    const file = folderFile('/ws/notes.md', 'notes.md')

    expect(resolveRemoteFileUrlTarget(state, file, file.relativePath)).toBeNull()
  })
})
