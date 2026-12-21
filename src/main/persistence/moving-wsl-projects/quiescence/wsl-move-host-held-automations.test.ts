import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationListResult } from '../../../../shared/automations/ownership/automation-list-scope'
import type { OrcadMigrationDormantStatePayload } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence } from './wsl-move-scope-guard'
import {
  assertWslMoveAutomationRunsHere,
  withoutWslMoveHostHeldAutomations
} from './wsl-move-host-held-automations'

const environments = vi.hoisted((): { list: unknown[] } => ({ list: [] }))
vi.mock(
  '../../../../shared/remote-runtime/host-store/runtime-environment-store-operations',
  () => ({
    listEnvironments: () => environments.list
  })
)
vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({ isGatedOffWslHost: () => false }))

const UBUNTU_HOST = { id: 'env-1', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }

const row = (id: string, projectId: string): Automation => ({
  id,
  name: id,
  prompt: 'Sweep',
  precheck: null,
  agentId: 'claude',
  runContext: null,
  projectId,
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'new_per_run',
  workspaceId: null,
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1,
  enabled: false,
  nextRunAt: 2,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: 1,
  updatedAt: 1
})

function listed(automations: Automation[]): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the filter reads ids only.
  const result = {
    automations,
    items: automations.map(({ id }) => ({ automationId: id }))
  } as unknown as AutomationListResult
  return withoutWslMoveHostHeldAutomations(result, () => userDataPath).automations.map(
    ({ id }) => id
  )
}

let userDataPath: string
beforeAll(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-host-held-'))
  loadWslMoveFence(userDataPath)
  const dormantState: OrcadMigrationDormantStatePayload = {
    version: 1,
    worktreeMeta: [],
    worktreeLineage: [],
    workspaceLineage: [],
    sparsePresets: [],
    retiredWorktreeNames: [],
    retiredWorktreeNamespaces: [],
    automations: [
      { ...row('paused-here', 'repo-1'), schedulerOwner: 'remote_host_service' },
      { ...row('retargeted', 'repo-1'), schedulerOwner: 'remote_host_service' }
    ]
  }
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture('move-1', 'destination-committed', {}, {}, dormantState)
  )
})
afterAll(() => rmSync(userDataPath, { recursive: true, force: true }))

describe('a moved project copy its WSL host holds', () => {
  it('leaves user lists and refuses Run Now only while it targets the move and its host is registered', () => {
    environments.list = [UBUNTU_HOST]
    const copies = [
      row('paused-here', 'repo-1'),
      row('retargeted', 'repo-2'),
      row('mine', 'repo-1')
    ]
    expect(listed(copies)).toEqual(['retargeted', 'mine'])
    expect(() => assertWslMoveAutomationRunsHere(copies[0], () => userDataPath)).toThrow(
      'Ubuntu WSL host'
    )
    expect(() => assertWslMoveAutomationRunsHere(copies[1], () => userDataPath)).not.toThrow()

    environments.list = []
    expect(listed(copies)).toEqual(['paused-here', 'retargeted', 'mine'])
    expect(() => assertWslMoveAutomationRunsHere(copies[0], () => userDataPath)).not.toThrow()
  })
})
