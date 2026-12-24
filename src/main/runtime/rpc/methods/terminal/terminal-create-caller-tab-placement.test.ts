import { describe, expect, it, vi } from 'vitest'
import {
  LEAF_B,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../../terminal/layout/main-owned-workspace-runtime-fixture'
import { TERMINAL_LIFECYCLE_METHODS } from './terminal-lifecycle-methods'

const CALLER_TAB = 'tab-caller'
const NEXT_TAB = 'tab-next'

describe('terminal.create from a terminal', () => {
  it('appends each new tab to the group and folder of the tab showing the caller’s pane, in creation order', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime, session } = fixture
    const groups = () => session().tabGroups?.[WORKTREE_ID] ?? []
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: CALLER_TAB,
      leafId: LEAF_B
    })
    await runtime.applyLayoutCommand({
      type: 'splitGroup',
      workspace: WORKTREE_ID,
      tabId: CALLER_TAB,
      besideGroupId: groups()[0]!.id,
      direction: 'right'
    })
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: NEXT_TAB,
      leafId: '33333333-3333-4333-8333-333333333333',
      groupId: groups()[1]!.id
    })
    await runtime.applyLayoutCommand({
      type: 'setTabFolder',
      workspace: WORKTREE_ID,
      tabIds: [CALLER_TAB, NEXT_TAB],
      folder: { name: 'Build' }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a create makes.
    runtime.setPtyController({
      spawn: async ({ tabId, leafId }: { tabId: string; leafId: string }) => {
        const id = `pty-${tabId}`
        fixture.bindPane(tabId, leafId, id)
        return { id }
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
    const create = TERMINAL_LIFECYCLE_METHODS.find((method) => method.name === 'terminal.create')!

    // The pane was dragged here from the left tab, so its key still names that one.
    const params = create.params!.parse({
      worktree: `id:${WORKTREE_ID}`,
      callerPaneKey: `${TAB_ID}:${LEAF_B}`
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a CLI create reads only the runtime from its context.
    const context = { runtime } as never
    const createdTabId = async () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.create replies with the terminal it made.
      const reply = (await create.handler(params, context)) as { terminal: { tabId: string } }
      return reply.terminal.tabId
    }
    const first = await createdTabId()
    const second = await createdTabId()

    expect(groups().map((group) => group.tabOrder)).toEqual([
      [TAB_ID],
      [CALLER_TAB, NEXT_TAB, first, second]
    ])
    // And in the caller's tab's folder, as a worker joins its coordinator's.
    expect(groups()[1]!.folders?.map((folder) => folder.tabIds)).toEqual([
      [CALLER_TAB, NEXT_TAB, first, second]
    ])
  })
})
