import { describe, expect, it } from 'vitest'
import { wslUsageSnapshotSchema } from '../../shared/telemetry/schemas/telemetry-wsl-usage-event-schemas'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../shared/wsl-move/wsl-move-orchestrator-types'
import { buildWslUsageSnapshot, type WslUsageSnapshotInput } from './wsl-usage-snapshot'

const record = (distro: string, state: WslMoveOrchestratorState): WslMoveOrchestratorRecord => ({
  distro,
  state,
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0
})

const bridge = (distro: string) => ({
  location: 'distro_fs' as const,
  kind: 'git' as const,
  distro,
  bridge: true as const
})

const input: WslUsageSnapshotInput = {
  registeredDistroCount: 5,
  userDistros: [
    { distro: 'Ubuntu', version: 2, state: 'running' },
    { distro: 'Debian', version: 2, state: 'stopped' },
    { distro: 'Legacy', version: 1, state: 'stopped' },
    { distro: 'Arch', version: 2, state: 'stopped' }
  ],
  wslPackageVersion: null,
  wslAvailableCached: true,
  projects: [
    bridge('ubuntu'),
    bridge('Ubuntu'),
    bridge('Debian'),
    bridge('Legacy'),
    bridge('Arch'),
    bridge('Gone'),
    // A WSL host's own project is not a bridge project.
    { location: 'distro_fs', kind: 'git', distro: 'Ubuntu' }
  ],
  windowsDriveReposWithWslWorktrees: 0,
  wslHostsGateOpen: true
}

describe('wsl_usage_snapshot bridge projects', () => {
  it('counts bridge projects by WSL version and by their distro move state', () => {
    const props = buildWslUsageSnapshot({
      ...input,
      autoMoveState: 'rollout_in',
      moveRecords: [
        record('Ubuntu', { kind: 'pending' }),
        record('Debian', { kind: 'parked', reason: 'declined', cause: 'not-asked' }),
        record('Legacy', { kind: 'parked', reason: 'attempts-exhausted' }),
        record('Arch', { kind: 'done', migrationId: 'm1' })
      ]
    })
    expect(props).toMatchObject({
      wsl_move_auto_move: 'rollout_in',
      bridge_projects: '6-20',
      bridge_projects_wsl1: '1',
      bridge_projects_wsl2: '2-5',
      bridge_projects_move_none: '1',
      bridge_projects_move_prompted: '2-5',
      bridge_projects_move_in_progress: '0',
      bridge_projects_move_parked: '0',
      bridge_projects_move_declined: '1',
      bridge_projects_move_moved: '1',
      bridge_projects_move_failed: '1'
    })
    expect(wslUsageSnapshotSchema.parse(props)).toEqual(props)
  })

  it('leaves the move states out, not all none, while the orchestrator is not running', () => {
    const props = buildWslUsageSnapshot({ ...input, moveRecords: null })
    expect(props.bridge_projects).toBe('6-20')
    expect(
      wslUsageSnapshotSchema.safeParse({ ...props, wsl_move_auto_move: 'maybe' }).success
    ).toBe(false)
    expect(Object.keys(props).filter((key) => key.startsWith('bridge_projects_move_'))).toEqual([])
  })
})
