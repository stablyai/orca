import { describe, expect, it } from 'vitest'
import type {
  WslMoveNewDistroProject,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, stateOf } from './wsl-move-orchestrator.test-support'
import { applyWslMoveNewHostAccepted } from './wsl-move-orchestrator-external-transitions'
import { applyWslMoveNewDistroProjectsAction } from './wsl-move-orchestrator-new-distro-projects'

const project = (id: string, folder: 'missing' | 'present'): WslMoveNewDistroProject => ({
  kind: 'repo',
  id,
  name: id,
  path: `/home/dev/${id}`,
  folder
})

const replaced = (projects: WslMoveNewDistroProject[]): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state: { kind: 'distro-replaced' },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0,
  answer: null,
  newDistroProjects: { projects }
})

describe('the projects a replaced distro’s host could not re-take', () => {
  it('keeps the user’s Remove and Add on host when a later Move names them again', () => {
    const before = replaced([
      { ...project('repo-1', 'missing'), removed: true },
      { ...project('repo-2', 'present'), added: true }
    ])
    const left = [
      project('repo-1', 'missing'),
      project('repo-2', 'present'),
      project('repo-3', 'missing')
    ]
    const after = applyWslMoveNewHostAccepted(before, { migrationId: 'm1' }, 'guid', left, 1)
    expect(after.newDistroProjects?.projects).toEqual([
      { ...project('repo-1', 'missing'), removed: true },
      { ...project('repo-2', 'present'), added: true },
      project('repo-3', 'missing')
    ])
  })

  it('removes only missing ones, and marks added only the present ones the host took', () => {
    const before = replaced([
      project('repo-1', 'missing'),
      project('repo-2', 'present'),
      project('repo-3', 'present')
    ])
    const removed = applyWslMoveNewDistroProjectsAction(before, 'remove-not-found', [], 1)
    expect(removed.newDistroProjects?.projects).toEqual([
      { ...project('repo-1', 'missing'), removed: true },
      project('repo-2', 'present'),
      project('repo-3', 'present')
    ])
    const added = applyWslMoveNewDistroProjectsAction(removed, 'added-on-host', ['repo:repo-2'], 2)
    expect(added.newDistroProjects?.projects[1]).toEqual({
      ...project('repo-2', 'present'),
      added: true
    })
    expect(added.newDistroProjects?.projects[2]).toEqual(project('repo-3', 'present'))
    expect(applyWslMoveNewDistroProjectsAction(added, 'added-on-host', ['repo:repo-1'], 3)).toBe(
      added
    )
  })
})

describe('a Move to host that stops before changing anything', () => {
  it.each([
    ['folders_unreadable', 'folders-unreadable'],
    ['registry_unreadable', 'registry-unreadable'],
    ['move_running', 'move-running']
  ] as const)('says why on %s, keeping the offer', async (detail, failed) => {
    const ports = fakePorts({
      movedDistros: () => ['Ubuntu'],
      finishedMove: () => ({ migrationId: 'm0', distroGuid: 'old' }),
      checkMovedDistro: async () => 'replaced',
      releaseForNewHost: async () => ({ kind: 'failed', detail })
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced', failed })
    expect(ports.preview).not.toHaveBeenCalled()
    orchestrator.dispose()
  })
})
