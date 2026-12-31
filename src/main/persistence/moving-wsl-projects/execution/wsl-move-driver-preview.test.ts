import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import type * as PlanModule from './wsl-move-driver-plan'

const prepareWslMove = vi.hoisted(() => vi.fn())
vi.mock('./wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<typeof PlanModule>()),
  prepareWslMove
}))

const { previewWslMove } = await import('./wsl-move-driver-preview')
const { NoWslMoveProjectExportsError } = await import('./wsl-move-driver-plan-export')

function depsWithWait(wait: (ms: number) => Promise<void>): WslMoveDriverDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preview reads only these.
  return {
    newMigrationId: () => 'migration-1',
    now: () => new Date(0),
    quiesce: { wait }
  } as unknown as WslMoveDriverDeps
}

describe('previewWslMove', () => {
  beforeEach(() => void prepareWslMove.mockReset())

  it('names each project for the dialog when none of the distro exports', async () => {
    const refused = [{ kind: 'repo' as const, id: 'a', reason: 'saved-state-blocked' as const }]
    prepareWslMove
      .mockRejectedValueOnce(new NoWslMoveProjectExportsError(new Error('bad row'), refused))
      .mockResolvedValueOnce({ outcome: 'refused', code: 'wsl_move_export_incomplete', refused })
    const preview = () =>
      previewWslMove(
        depsWithWait(async () => {}),
        { distro: 'Ubuntu' }
      )
    const named = { outcome: 'refused', code: 'wsl_move_nothing_new', refused }
    await expect(preview()).resolves.toEqual(named)
    await expect(preview()).resolves.toEqual(named)
  })

  it.each([true, false])('warns when relayed phones lose the projects: %s', async (loses) => {
    prepareWslMove.mockResolvedValue({
      plan: {},
      host: {},
      blockers: [],
      scope: { workspaceIds: [] },
      exported: { manifest: { payload: {} }, workspaceIds: [], chatCount: 0 }
    })
    const deps = { ...depsWithWait(async () => {}), relayedPhonesLoseProjects: () => loses }
    const preview = await previewWslMove(deps, { distro: 'Ubuntu' })
    expect('relayedPhonesLoseProjects' in preview).toBe(loses)
  })
})
