import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { heavyWslMoverProfile } from '../../persistence/__fixtures__/wsl-mover/wsl-mover-heavy-profile'
import {
  repo,
  terminalTab,
  WSL_MOVER_DISTRO,
  type WslMoverPaths
} from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import type { WslMoveProjectionInput } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-state-projection'
import { WslDriveUncKeyCollisionError } from './wsl-drive-unc-identity-rewrite'
import { rewriteWslDriveUncState } from './wsl-drive-unc-state-rewrite'

// Each fixture's Linux paths, put under the C: drive: as the distro sees it, then as Windows does.
const unc: WslMoverPaths = {
  side: 'source',
  at: (linuxPath, spelling = 'wsl.localhost') =>
    `\\\\${spelling}\\${WSL_MOVER_DISTRO}\\mnt\\c${linuxPath.replaceAll('/', '\\')}`,
  fileUrl: (linuxPath) => `file://wsl.localhost/${WSL_MOVER_DISTRO}/mnt/c${linuxPath}`
}
const drive: WslMoverPaths = {
  side: 'source',
  at: (linuxPath) => `C:${linuxPath.replaceAll('/', '\\')}`,
  fileUrl: (linuxPath) => `file:///C:${linuxPath}`
}

function persisted(input: WslMoveProjectionInput): PersistedState {
  return {
    ...getDefaultPersistedState('/home/me'),
    ...input.state,
    workspaceSession: Object.assign(
      getDefaultPersistedState('/home/me').workspaceSession,
      input.session
    ),
    ui: { ...getDefaultPersistedState('/home/me').ui, ...input.ui }
  }
}

function convert(state: PersistedState, repoIds: string[], folderWorkspaceIds: string[] = []) {
  return rewriteWslDriveUncState(state, { distro: WSL_MOVER_DISTRO, repoIds, folderWorkspaceIds })
}

describe('rewriteWslDriveUncState', () => {
  it('rewrites minted PTY session ids, keeping the incarnation suffix', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    const oldId = `repo-a::${unc.at('/home/dev/app')}`
    const minted = `${oldId}@@4f1c`
    before.workspaceSession.tabsByWorktree[oldId] = [terminalTab('tab-1', oldId, null, minted)]
    before.workspaceSession.terminalLayoutsByTabId['tab-1'] = {
      root: { type: 'leaf', leafId: 'leaf-1' },
      activeLeafId: 'leaf-1',
      expandedLeafId: null,
      ptyIdsByLeafId: { 'leaf-1': minted }
    }
    const { state } = convert(before, ['repo-a', 'repo-b'])
    const newId = `repo-a::${drive.at('/home/dev/app')}`
    expect(state.workspaceSession.tabsByWorktree[newId]?.[0]?.ptyId).toBe(`${newId}@@4f1c`)
    expect(state.workspaceSession.terminalLayoutsByTabId['tab-1']?.ptyIdsByLeafId).toEqual({
      'leaf-1': `${newId}@@4f1c`
    })
  })

  it('rewrites a forgotten checkout elsewhere on the drive, so it stays hidden', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    before.repos = before.repos.map((row) =>
      row.id === 'repo-a' ? { ...row, forgottenWorktreePaths: [unc.at('/scratch/old-wt')] } : row
    )
    const { state } = convert(before, ['repo-a', 'repo-b'])
    expect(state.repos.find((row) => row.id === 'repo-a')?.forgottenWorktreePaths).toEqual([
      drive.at('/scratch/old-wt')
    ])
  })

  it('refuses a project that would keep an unconverted repo', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    before.projects = [{ ...before.projects[0], sourceRepoIds: ['repo-a', 'repo-b'] }]
    expect(() => convert(before, ['repo-a'])).toThrow('wsl_drive_unc_project_split')
  })

  it('converts a project whose other repo is on another host, leaving that repo as it was', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    before.projects = [{ ...before.projects[0], sourceRepoIds: ['repo-a', 'repo-b'] }]
    before.repos = before.repos.map((row) =>
      row.id === 'repo-b' ? { ...row, connectionId: 'ssh-1' } : row
    )
    const remoteKeys = Object.keys(before.workspaceSession.tabsByWorktree).filter((key) =>
      key.startsWith('repo-b::')
    )
    const { state } = convert(before, ['repo-a'])
    expect(state.projects[0]?.localWindowsRuntimePreference).toEqual({
      kind: 'wsl',
      distro: WSL_MOVER_DISTRO,
      git: 'windows-host'
    })
    expect(state.repos.find((row) => row.id === 'repo-b')).toEqual(
      before.repos.find((row) => row.id === 'repo-b')
    )
    expect(remoteKeys).not.toEqual([])
    for (const key of remoteKeys) {
      expect(state.workspaceSession.tabsByWorktree[key]).toEqual(
        before.workspaceSession.tabsByWorktree[key]
      )
    }
  })

  it('still refuses when the unconverted local repo has a same-id twin on another host', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    before.projects = [{ ...before.projects[0], sourceRepoIds: ['repo-a', 'repo-b'] }]
    const twin = before.repos
      .filter((row) => row.id === 'repo-b')
      .map((row) => ({ ...row, connectionId: 'ssh-1' }))
    before.repos = [...before.repos, ...twin]
    expect(() => convert(before, ['repo-a'])).toThrow('wsl_drive_unc_project_split')
  })

  it('drops the drive-keyed row startup discovery wrote for the saved UNC worktree', () => {
    // Seeded shape: WSL Git lists the UNC project's folder as C:\, so discovery wrote a bare row.
    const before = persisted(heavyWslMoverProfile(unc))
    const oldId = `repo-a::${unc.at('/home/dev/app')}`
    const newId = `repo-a::${drive.at('/home/dev/app')}`
    before.worktreeMeta[oldId] = { ...before.worktreeMeta[oldId], instanceId: 'saved' }
    before.worktreeMeta[newId] = {
      instanceId: 'discovered',
      displayName: '',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 2,
      lastActivityAt: 0,
      workspaceStatus: 'in-progress',
      hostId: 'local'
    }
    before.worktreeIdentityAliases = {
      [`local|${oldId}`]: ['wt2:local:saved'],
      [`local|${newId}`]: ['wt2:local:discovered']
    }
    before.worktreeMetaByIdentity = { 'wt2:local:discovered': before.worktreeMeta[newId] }
    const { state } = convert(before, ['repo-a', 'repo-b'])
    expect(state.worktreeMeta[newId]).toMatchObject({
      instanceId: 'saved',
      displayName: 'app',
      priorWorktreeIds: [oldId]
    })
    expect(state.worktreeMeta[oldId]).toBeUndefined()
    expect(state.worktreeIdentityAliases).toEqual({ [`local|${newId}`]: ['wt2:local:saved'] })
    expect(state.worktreeMetaByIdentity).toEqual({})
    expect(state.workspaceSession.tabsByWorktree[newId]).toEqual([
      expect.objectContaining({ id: 'tab-1', worktreeId: newId })
    ])
  })

  it('keeps a drive-keyed row whose status the user chose, refusing instead of dropping it', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    const oldId = `repo-a::${unc.at('/home/dev/app')}`
    const newId = `repo-a::${drive.at('/home/dev/app')}`
    before.worktreeMeta[newId] = {
      instanceId: 'discovered',
      displayName: '',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 2,
      lastActivityAt: 0,
      // Discovery writes the default; 'done' is something the user set.
      workspaceStatus: 'done',
      hostId: 'local'
    }
    expect(before.worktreeMeta[oldId]).toBeDefined()
    expect(() => convert(before, ['repo-a', 'repo-b'])).toThrow(
      new WslDriveUncKeyCollisionError(newId)
    )
  })

  it('maps a bare path only inside a converted folder', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    before.repos = [...before.repos, repo('repo-c', unc.at('/home/dev/other'))]
    before.ui = {
      ...before.ui,
      explorerDisplayRootByWorktree: {
        [`repo-a::${unc.at('/home/dev/app')}`]: unc.at('/home/dev/app/src'),
        [`repo-c::${unc.at('/home/dev/other')}`]: unc.at('/home/dev/other/src')
      }
    }
    const { state } = convert(before, ['repo-a', 'repo-b'])
    expect(state.ui.explorerDisplayRootByWorktree).toEqual({
      [`repo-a::${drive.at('/home/dev/app')}`]: drive.at('/home/dev/app/src'),
      [`repo-c::${unc.at('/home/dev/other')}`]: unc.at('/home/dev/other/src')
    })
  })

  it('leaves an SSH project path alone when it shares the converted repo id', () => {
    const before = persisted(heavyWslMoverProfile(unc))
    before.repos = [
      repo('repo-shared', unc.at('/home/dev/desktop')),
      { ...repo('repo-shared', unc.at('/home/dev/remote')), connectionId: 'ssh-1' }
    ]
    const { state } = convert(before, ['repo-shared'])
    expect(state.repos.map(({ path }) => path)).toEqual([
      drive.at('/home/dev/desktop'),
      unc.at('/home/dev/remote')
    ])
  })

  describe('a folder group whose members convert in separate passes', () => {
    const parentAfter = (state: PersistedState) => state.projectGroups[0]?.parentPath

    it('follows them once the last one converts', () => {
      const first = convert(folderGroupProfile(), ['repo-a']).state
      expect(parentAfter(first)).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\work')
      const second = convert(first, [], ['folder-b']).state
      expect(second.repos[0]?.path).toBe('C:\\work\\a')
      expect(second.folderWorkspaces[0]?.folderPath).toBe('C:\\work\\b')
      expect(parentAfter(second)).toBe('C:\\work')
    })

    it.each([
      ['on the distro drive', { path: unc.at('/work/c') }],
      ['inside the distro', { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\c' }],
      ['on another host', { path: 'C:\\work\\c', connectionId: 'ssh-1' }]
    ])('stays while a member is %s', (_where, member) => {
      const before = folderGroupProfile()
      before.repos.push({ ...repo('repo-c', ''), ...member, projectGroupId: 'group-1' })
      const { state } = convert(convert(before, ['repo-a']).state, [], ['folder-b'])
      expect(parentAfter(state)).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\work')
    })

    it('stays when the pass converts none of its members', () => {
      const before = folderGroupProfile()
      before.folderWorkspaces = []
      before.repos = [
        { ...repo('repo-a', 'C:\\work\\a'), projectGroupId: 'group-1' },
        repo('repo-c', unc.at('/other/c'))
      ]
      expect(convert(before, ['repo-c']).state.projectGroups).toBe(before.projectGroups)
    })
  })
})

function folderGroupProfile(): PersistedState {
  const row = { createdAt: 0, updatedAt: 0 }
  return {
    ...getDefaultPersistedState('/home/me'),
    repos: [{ ...repo('repo-a', unc.at('/work/a')), projectGroupId: 'group-1' }],
    folderWorkspaces: [
      {
        ...row,
        id: 'folder-b',
        projectGroupId: 'group-1',
        name: 'b',
        folderPath: unc.at('/work/b'),
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0
      }
    ],
    projectGroups: [
      {
        ...row,
        id: 'group-1',
        name: 'work',
        parentPath: unc.at('/work'),
        parentGroupId: null,
        createdFrom: 'folder-scan',
        tabOrder: 0,
        isCollapsed: false,
        color: null
      }
    ]
  }
}
