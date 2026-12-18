// A GLM sign-in setup terminal has no workspace row: main must start it in the floating
// directory under its own id, not refuse the branded selector as an unknown worktree.
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setupMainOwnedWorkspace } from '../layout/main-owned-workspace-runtime-fixture'

const SETUP_ID = 'ephemeral-setup-terminal:zcode-sign-in-terminal'
const TAB = 'tab-glm-setup'
const LEAF = '33333333-3333-4333-8333-333333333333'

type SpawnCall = { cwd?: string; worktreeId?: string }

async function setupWithEmptyCatalog() {
  const fixture = await setupMainOwnedWorkspace()
  const { runtime } = fixture
  // An empty fleet catalog: the real one holds no row for a branded setup id either.
  const internals = runtime as unknown as { listResolvedWorktrees: () => Promise<unknown[]> }
  vi.spyOn(internals, 'listResolvedWorktrees').mockResolvedValue([])
  return { fixture, runtime }
}

describe('an ephemeral setup terminal on a main-owned pane', () => {
  it('starts in the floating directory instead of failing its unknown-workspace selector', async () => {
    const { fixture, runtime } = await setupWithEmptyCatalog()
    const spawned: SpawnCall[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture's store writes the session as main's spawn binding does.
    const { store } = runtime as unknown as {
      store: { setWorkspaceSession: (next: unknown) => void }
    }
    runtime.setPtyController({
      // As the real spawn does: the pane is bound in main's layout before the terminal registers.
      spawn: async (args: SpawnCall) => {
        spawned.push(args)
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB]!
        store.setWorkspaceSession({
          ...current,
          terminalLayoutsByTabId: {
            ...current.terminalLayoutsByTabId,
            [TAB]: { ...layout, ptyIdsByLeafId: { [LEAF]: 'pty-setup' } }
          }
        })
        return { id: 'pty-setup' }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    } as never)
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: SETUP_ID,
      tabId: TAB,
      leafId: LEAF
    })

    const started = await runtime.ensureRestoredPaneStarted({
      worktreeId: SETUP_ID,
      tabId: TAB,
      leafId: LEAF
    })

    expect(started?.id).toBe('pty-setup')
    expect(spawned[0]?.worktreeId).toBe(SETUP_ID)
    expect(spawned[0]?.cwd).toBe(resolve(homedir()))
    const settled = await runtime.settledPaneForAttach({
      worktreeId: SETUP_ID,
      tabId: TAB,
      leafId: LEAF
    })
    expect(settled.start).toBeNull()
  })

  it('resolves setup selectors to the floating directory under their own workspace id', async () => {
    const { runtime } = await setupWithEmptyCatalog()

    const scope = await runtime.resolveTerminalWorkspaceLaunchScope(`id:${SETUP_ID}`)
    expect(scope.id).toBe(SETUP_ID)
    expect(scope.path).toBe(resolve(homedir()))
    expect(scope.connectionId).toBeNull()
    expect(scope.repo).toBeNull()

    const bare = await runtime.resolveTerminalWorkspaceLaunchScope(SETUP_ID)
    expect(bare.id).toBe(SETUP_ID)

    // The floating sentinel keeps its own resolution.
    const floating = await runtime.resolveTerminalWorkspaceLaunchScope(
      `id:${FLOATING_TERMINAL_WORKTREE_ID}`
    )
    expect(floating.id).toBe(FLOATING_TERMINAL_WORKTREE_ID)
  })
})
