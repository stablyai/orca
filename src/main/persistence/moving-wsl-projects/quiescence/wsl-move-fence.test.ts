import { describe, expect, it } from 'vitest'
import type {
  WslMoveCutover,
  WslMoveCutoverPhase
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { OrcadMigrationDormantStatePayload } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { wslMoveFenceFromCutovers } from './wsl-move-fence'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fence reads only the carried automations.
const dormantState = {
  automations: [
    { id: 'on-here', projectId: 'repo-1', workspaceId: null },
    { id: 'paused-here', projectId: 'repo-1', workspaceId: null }
  ]
} as unknown as OrcadMigrationDormantStatePayload

function hostHeld(phase: WslMoveCutoverPhase, extra: Partial<WslMoveCutover> = {}): string[] {
  const cutover = wslMoveCutoverFixture(
    'move-1',
    phase,
    { automationsToReenable: ['on-here'], ...extra },
    { repoIds: ['repo-1'] },
    dormantState
  )
  return [...wslMoveFenceFromCutovers([cutover]).hostHeldAutomations.keys()].sort()
}

describe('the automations a WSL host holds', () => {
  it('counts a carried automation once the host confirms it, never before or after a release', () => {
    expect(hostHeld('blobs-transferred')).toEqual([])
    expect(hostHeld('destination-committed')).toEqual(['paused-here'])
    expect(hostHeld('destination-committed', { reenabledAutomationIds: ['on-here'] })).toEqual([
      'on-here',
      'paused-here'
    ])
    expect(
      hostHeld('retained', { released: { repoIds: ['repo-1'], folderWorkspaceIds: [] } })
    ).toEqual([])
  })
})
