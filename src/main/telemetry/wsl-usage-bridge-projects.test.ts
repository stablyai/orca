import { describe, expect, it } from 'vitest'
import { wslUsageSnapshotSchema } from '../../shared/telemetry/schemas/telemetry-wsl-usage-event-schemas'
import type { Repo } from '../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../shared/wsl-move/wsl-move-orchestrator-types'
import { collectWslProjects } from './wsl-usage-projects'
import { buildWslUsageSnapshot, type WslUsageSnapshotInput } from './wsl-usage-snapshot'

const record = (distro: string, state: WslMoveOrchestratorState): WslMoveOrchestratorRecord => ({
  distro,
  state,
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0
})

let nextId = 0
const repo = (path: string, extra: Partial<Repo> = {}): Repo => ({
  id: `repo-${++nextId}`,
  path,
  displayName: 'p',
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})

const repos: Repo[] = [
  repo('\\\\wsl.localhost\\Ubuntu\\home\\dev\\a'),
  repo('\\\\wsl.localhost\\ubuntu\\home\\dev\\b'),
  repo('\\\\wsl.localhost\\Debian\\home\\dev\\c'),
  repo('\\\\wsl.localhost\\Legacy\\home\\dev\\d'),
  repo('\\\\wsl.localhost\\Arch\\home\\dev\\e'),
  // A Windows drive seen through the distro: the mover refuses it, so it is no bridge project.
  repo('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\f'),
  // The retained source row of a project a move took to its host.
  repo('\\\\wsl.localhost\\Ubuntu\\home\\dev\\g', {
    orcadRetained: { migrationId: 'm1', environmentId: 'wsl:Ubuntu' }
  })
]

const folder = (folderPath: string, extra: Partial<FolderWorkspace> = {}): FolderWorkspace => ({
  id: `folder-${++nextId}`,
  projectGroupId: 'group',
  name: 'f',
  folderPath,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0,
  ...extra
})

const folderWorkspaces: FolderWorkspace[] = [
  folder('\\\\wsl.localhost\\Ubuntu\\home\\dev\\h'),
  folder('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\i'),
  folder('\\\\wsl.localhost\\Ubuntu\\home\\dev\\j', {
    orcadRetained: { migrationId: 'm2', environmentId: 'wsl:Ubuntu' }
  }),
  // An SSH folder is never a local bridge project.
  folder('\\\\wsl.localhost\\Ubuntu\\home\\dev\\k', { connectionId: 'ssh-1' })
]

function snapshot(extra: Partial<WslUsageSnapshotInput>) {
  const store = {
    getRepos: () => repos,
    getProjects: () => [],
    getFolderWorkspaces: () => folderWorkspaces,
    getProjectGroups: () => [],
    getHostRepoCatalogSnapshots: () => ({}),
    getSettings: () => ({})
  }
  return buildWslUsageSnapshot({
    registeredDistroCount: 4,
    userDistros: [
      { distro: 'Ubuntu', version: 2, state: 'running' },
      { distro: 'Debian', version: 2, state: 'stopped' },
      { distro: 'Legacy', version: 1, state: 'stopped' },
      { distro: 'Arch', version: 2, state: 'stopped' }
    ],
    wslPackageVersion: null,
    wslAvailableCached: true,
    projects: collectWslProjects(store, true, () => new Map(), null),
    windowsDriveReposWithWslWorktrees: 0,
    wslHostsGateOpen: true,
    ...extra
  })
}

describe('wsl_usage_snapshot bridge projects', () => {
  it('counts unmoved bridge projects by version and move state, moved ones apart', () => {
    const props = snapshot({
      autoMoveState: 'rollout_in',
      bridgeOfflineState: 'rollout_out',
      moveRecords: [
        record('Ubuntu', { kind: 'pending' }),
        // "Don't ask again" kept as the answer through a later state (#60251) still reads declined.
        { ...record('Debian', { kind: 'pending' }), answer: { choice: 'not-asked' } },
        record('Legacy', { kind: 'parked', reason: 'attempts-exhausted' }),
        record('Arch', { kind: 'deferred', blockers: [], rechecks: 0 })
      ]
    })
    expect(props).toMatchObject({
      wsl_move_auto_move: 'rollout_in',
      wsl_bridge_offline: 'rollout_out',
      bridge_projects: '6-20',
      bridge_projects_moved: '2-5',
      bridge_projects_wsl1: '1',
      bridge_projects_wsl2: '2-5',
      bridge_projects_move_none: '2-5',
      bridge_projects_move_in_progress: '1',
      bridge_projects_move_parked: '0',
      bridge_projects_move_declined: '1',
      bridge_projects_move_failed: '1'
    })
    expect(wslUsageSnapshotSchema.parse(props)).toEqual(props)
  })

  it('counts exactly the movable unmoved rows, folder workspaces included', () => {
    // Five repos and one folder; the /mnt/c, retained and SSH rows never count as unmoved.
    const props = snapshot({})
    expect(props.bridge_projects).toBe('6-20')
    expect(props.projects_wsl_distro_fs).toBe('6-20')
    expect(props.projects_wsl_folder).toBe('2-5')
  })

  it('leaves the move states out, not all none, while the orchestrator is not running', () => {
    const props = snapshot({ moveRecords: null })
    expect(Object.keys(props).filter((key) => key.startsWith('bridge_projects_move_'))).toEqual([])
    expect(
      wslUsageSnapshotSchema.safeParse({ ...props, wsl_move_auto_move: 'maybe' }).success
    ).toBe(false)
    expect(
      wslUsageSnapshotSchema.safeParse({ ...props, wsl_bridge_offline: 'maybe' }).success
    ).toBe(false)
  })
})
