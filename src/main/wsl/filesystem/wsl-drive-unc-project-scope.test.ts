import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { collectWslDriveUncScope, wslDriveUncRefusedSplitBy } from './wsl-drive-unc-project-scope'
import type { WindowsDriveMount } from './wsl-guest-drive-mountinfo'

const C_MOUNT: WindowsDriveMount[] = [{ mountPoint: '/mnt/c', windowsRoot: 'C:\\' }]

function makeRepo(id: string, path: string, worktreeBasePath?: string): Repo {
  return { id, name: id, path, worktreeBasePath } as Repo
}

// Guards against another project's conversion rewriting shared path-based state when an
// unconvertible `/mnt/<drive>` repo (whose `..` climbs above the mount) also owns a mappable root.
describe('collectWslDriveUncScope with escaping /mnt/<drive> repo paths', () => {
  it('refuses an escaping /mnt/<drive> repo and protects its separate mappable worktree base', () => {
    const escaped = makeRepo(
      'escaped',
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\..\\home',
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\worktrees'
    )
    const overlapping = makeRepo(
      'overlapping',
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\worktrees\\other'
    )
    const state = { repos: [escaped, overlapping], folderWorkspaces: [], projectGroups: [] }

    const scope = collectWslDriveUncScope(state, 'Ubuntu', C_MOUNT)

    expect(scope.repoIds).toEqual([])
    expect(scope.refused).toContainEqual({
      kind: 'repo',
      id: 'escaped',
      reason: 'not-windows-drive-mount'
    })
    expect(scope.refused).toContainEqual({
      kind: 'repo',
      id: 'overlapping',
      reason: 'overlaps-refused-project'
    })
    expect(
      wslDriveUncRefusedSplitBy(
        state,
        scope,
        'Ubuntu',
        { repoIds: ['overlapping'], folderWorkspaceIds: [] },
        () => ['\\\\wsl.localhost\\Ubuntu\\mnt\\c\\worktrees']
      )
    ).toEqual(expect.arrayContaining(['escaped']))
  })

  it('resolves dot segments in overlap comparison roots for aliased and re-entering paths', () => {
    const escapedWithDotBase = makeRepo(
      'escaped-dot-base',
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\..\\home\\proj',
      '\\\\wsl.localhost\\Ubuntu\\mnt\\d\\a\\..\\b'
    )
    const aliased = makeRepo('aliased', '\\\\wsl.localhost\\Ubuntu\\mnt\\d\\b')
    const rawParent = makeRepo('raw-parent', '\\\\wsl.localhost\\Ubuntu\\mnt\\d\\a')
    const reentered = makeRepo('reentered', '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\..\\c\\project')
    const wholeDrive = makeRepo('whole-drive', '\\\\wsl.localhost\\Ubuntu\\mnt\\c')
    const state = {
      repos: [escapedWithDotBase, aliased, rawParent, reentered, wholeDrive],
      folderWorkspaces: [],
      projectGroups: []
    }

    const scope = collectWslDriveUncScope(state, 'Ubuntu', [
      { mountPoint: '/mnt/c', windowsRoot: 'C:\\' },
      { mountPoint: '/mnt/d', windowsRoot: 'D:\\' }
    ])

    expect(scope.repoIds).toEqual([])
    expect(scope.refused).toContainEqual({
      kind: 'repo',
      id: 'escaped-dot-base',
      reason: 'not-windows-drive-mount'
    })
    expect(scope.refused).toContainEqual({
      kind: 'repo',
      id: 'aliased',
      reason: 'overlaps-refused-project'
    })
    expect(scope.refused).toContainEqual({
      kind: 'repo',
      id: 'raw-parent',
      reason: 'overlaps-refused-project'
    })
    expect(scope.refused).toContainEqual({
      kind: 'repo',
      id: 'reentered',
      reason: 'not-windows-drive-mount'
    })
    expect(scope.refused).toContainEqual({
      kind: 'repo',
      id: 'whole-drive',
      reason: 'overlaps-refused-project'
    })
    expect(
      wslDriveUncRefusedSplitBy(
        state,
        scope,
        'Ubuntu',
        { repoIds: ['aliased'], folderWorkspaceIds: [] },
        () => ['\\\\wsl.localhost\\Ubuntu\\mnt\\d\\b']
      )
    ).toEqual(expect.arrayContaining(['escaped-dot-base']))
    expect(
      wslDriveUncRefusedSplitBy(
        state,
        scope,
        'Ubuntu',
        { repoIds: ['whole-drive'], folderWorkspaceIds: [] },
        () => ['\\\\wsl.localhost\\Ubuntu\\mnt\\c']
      )
    ).toEqual(expect.arrayContaining(['reentered']))
  })

  it('still skips non-drvfs Linux repos and uppercase /MNT paths without adding refusals', () => {
    const state = {
      repos: [
        makeRepo('linux-home', '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'),
        makeRepo('upper-mnt', '\\\\wsl.localhost\\Ubuntu\\MNT\\c\\..\\home'),
        makeRepo('other-distro', '\\\\wsl.localhost\\Debian\\mnt\\c\\..\\home')
      ],
      folderWorkspaces: [],
      projectGroups: []
    }

    const scope = collectWslDriveUncScope(state, 'Ubuntu', C_MOUNT)
    expect(scope.repoIds).toEqual([])
    expect(scope.refused).toEqual([])
  })
})
