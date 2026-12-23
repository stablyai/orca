// The move reads the focus it journals from this computer's own session partition.
import { describe, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))
// Real registration would leave the production rewrite stores registered for later files in a shared worker.
vi.mock('../../persistence/moving-wsl-projects/startup/wsl-move-main-registration', () => ({
  ensureWslMoveStartupRegisteredInMain: () => {}
}))

const { createWslMoveDriverDeps } = await import('./wsl-move-driver-wiring')

describe("the move driver's session focus port", () => {
  it("reads the local partition's focus", () => {
    const getWorkspaceSession = vi.fn(() => ({
      activeWorktreeId: 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p',
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the port reads only the session.
    const store = { getWorkspaceSession } as unknown as Store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the port never reaches the runtime.
    const deps = createWslMoveDriverDeps(store, {} as OrcaRuntimeService, 'user', 'move')
    expect(deps.sessionFocus()).toEqual({
      activeWorktreeId: 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p',
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null
    })
    expect(getWorkspaceSession).toHaveBeenCalledWith('local')
  })
})
