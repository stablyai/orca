// A pane main holds is drawn by main's frames: starting its terminal asks the window to reveal
// nothing, so a reveal still in flight cannot remake the tab once the user has closed it.
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const TAB = 'tab-seeded'
const LEAF = '44444444-4444-4444-8444-444444444444'

describe('a main-held pane’s start', () => {
  it('reveals nothing to the window', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    type SessionWriter = { store: { setWorkspaceSession: (next: unknown) => void } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture's store writes the session as main's spawn binding does.
    const { store } = runtime as unknown as SessionWriter
    const reveals: unknown[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a start reaches only these notifier calls.
    runtime.setNotifier({
      revealTerminalSession: async (_worktreeId: string, opts: { tabId?: string }) => {
        reveals.push(opts)
        return { tabId: opts.tabId ?? '' }
      }
    } as unknown as RuntimeNotifier)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
    runtime.setPtyController({
      // As the real spawn does: the pane is bound in main's layout before the terminal registers.
      spawn: async () => {
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB]!
        store.setWorkspaceSession({
          ...current,
          terminalLayoutsByTabId: {
            ...current.terminalLayoutsByTabId,
            [TAB]: { ...layout, ptyIdsByLeafId: { [LEAF]: 'pty-started' } }
          }
        })
        return { id: 'pty-started' }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    } as never)
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })

    const started = await runtime.ensureRestoredPaneStarted({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })

    expect(started?.id).toBe('pty-started')
    expect(reveals).toEqual([])
  })
})
