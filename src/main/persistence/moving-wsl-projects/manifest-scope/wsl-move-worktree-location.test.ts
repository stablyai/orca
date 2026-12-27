import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMappedDriveRead } from '../../../wsl/filesystem/wsl-mapped-drive-share'
import { collectOrcadMigrationSourceDormantState } from '../../migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import {
  readWslMoveSourceDrives,
  wslMoveStartDriveRefusal
} from '../execution/wsl-move-driver-source-drives'
import { exportWslMoveManifest } from './wsl-move-manifest-export'
import { collectWslMoveScope } from './wsl-move-scope'

const SHARE = '\\\\wsl.localhost\\Ubuntu'
const OTHER_SHARE = '\\\\wsl.localhost\\Debian'
const IN_DISTRO = `${SHARE}\\home\\me\\app`
const project = (path: string, worktreeBasePath: string): Repo => ({
  id: 'app',
  path,
  worktreeBasePath,
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0
})

const shareOf = (letter: string): string | null =>
  letter === 'C' ? null : letter === 'Z' ? OTHER_SHARE : SHARE

it.each<{
  location: string
  path?: string
  git?: string
  /** What Windows says of `X:`, last known in the distro. */
  x?: WslMappedDriveRead
  worktree?: string
  outcome: string
}>([
  { location: 'C:\\trees', outcome: 'moves' },
  { location: '\\\\nas\\share\\trees', outcome: 'moves' },
  { location: '/mnt/c/trees', outcome: 'moves' },
  { location: `${SHARE}\\mnt\\c\\trees`, outcome: 'moves' },
  { location: 'C:\\trees', path: 'W:\\home\\me\\app', git: 'ubuntu', outcome: 'moves' },
  { location: 'C:\\trees', path: 'W:\\home\\me\\app', outcome: 'mixed-locations' },
  {
    location: 'C:\\trees',
    path: 'W:\\home\\me\\app',
    git: 'Debian',
    outcome: 'mixed-locations'
  },
  { location: 'C:\\trees', path: `${SHARE}\\mnt\\c\\app`, outcome: 'windows-drive' },
  { location: '/mnt/c/trees', path: `${SHARE}\\mnt\\c\\app`, outcome: 'windows-drive' },
  { location: '\\\\wsl.localhost\\Debian\\home\\me\\trees', outcome: 'mixed-locations' },
  { location: 'X:\\trees', x: 'unverifiable', outcome: 'mapped-drive-unverifiable' },
  { location: 'X:\\trees', x: 'disconnected', outcome: 'moves' },
  // `Z:` maps into another distro.
  { location: 'Z:\\trees', outcome: 'moves' },
  { location: 'Z:\\trees', worktree: 'Z:\\trees\\one', outcome: 'mixed-locations' }
])(
  'a project at $path with Worktree location $location (Git in $git, X: $x, worktree $worktree): $outcome',
  async ({ location, path = IN_DISTRO, git, x = 'unverifiable', worktree, outcome }) => {
    const catalog = {
      repos: [
        {
          ...project(path, location),
          ...(worktree ? { importedExternalWorktreePaths: [worktree] } : {})
        }
      ],
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: { tabsByWorktree: {} },
      gitDistroOf: () => git
    }
    const drives = await readWslMoveSourceDrives(
      {
        driveShares: {
          classify: async (letter) => ({ share: shareOf(letter) }),
          readNow: async (letter) => (letter === 'X' ? x : { share: shareOf(letter) })
        }
      },
      catalog,
      { distro: 'Ubuntu' }
    )
    const { repoIds, refused } = collectWslMoveScope(catalog, 'Ubuntu', drives)
    expect(repoIds.length > 0 ? 'moves' : refused.map(({ reason }) => reason).join()).toBe(outcome)
  }
)

it('refuses to start a project on a disconnected drive, not one whose location only names it', async () => {
  const start = async (path: string) => {
    const catalog = {
      repos: [project(path, 'X:\\trees')],
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: { tabsByWorktree: {} }
    }
    const request = { distro: 'Ubuntu', repoIds: ['app'] }
    const drives = await readWslMoveSourceDrives(
      {
        driveShares: {
          classify: async () => ({ share: SHARE }),
          readNow: async () => 'disconnected'
        }
      },
      catalog,
      request
    )
    return wslMoveStartDriveRefusal(catalog, request, drives, [], [])
  }
  expect(await start('X:\\home\\me\\app')).toMatchObject({
    outcome: 'refused',
    code: 'wsl_move_unavailable'
  })
  expect(await start(IN_DISTRO)).toBeNull()
})

it.each([
  ['C:\\trees', undefined],
  [`${SHARE}\\mnt\\c\\trees`, '/mnt/c/trees'],
  ['trees', 'trees']
])('sends the host Worktree location %s as %s', (location, sent) => {
  const repo = project(IN_DISTRO, location)
  const state = { ...getDefaultPersistedState('/tmp'), repos: [repo] }
  const { manifest } = exportWslMoveManifest(
    {
      getRepos: () => [repo],
      getSettings: () => state.settings,
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      parts: {
        orcadSourceExport: {
          inspectOrcadMigrationSourceDormantState: (from, catalog, environmentId, leaf) =>
            collectOrcadMigrationSourceDormantState(
              state,
              from,
              catalog,
              undefined,
              environmentId,
              leaf
            )
        }
      }
    },
    {
      migrationId: 'move-1',
      now: () => new Date(0),
      distro: 'Ubuntu',
      destinationEnvironmentId: 'wsl:Ubuntu',
      generation: 1,
      repoIds: ['app'],
      folderWorkspaceIds: []
    }
  )
  expect(manifest.payload.repositories[0].worktreeBasePath).toBe(sent)
})
