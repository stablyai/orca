import { expect, it } from 'vitest'
import type { RpcContext } from '../../core'
import type { RuntimeWorktreePsSummary } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { buildWorktreeListingPage } from '../../../workspaces/catalog/worktree-listing-host-scope'
import { HOST_LOAD_METHODS } from './host-load'

it('counts every agent on this machine, past the workspace page `agent list` reads', async () => {
  const workspaces = 10_001
  const worktrees = Array.from({ length: workspaces }, (_, index) => ({
    worktreeId: `repo::/w/${index}`,
    displayName: `w${index}`,
    agents: [
      {
        paneKey: `tab-${index}:1`,
        state: 'working',
        agentType: 'claude',
        taskTitle: null,
        displayName: null,
        lastAssistantMessage: null,
        updatedAt: 0
      }
    ]
  }))
  const runtime = {
    getWorktreePs: async (limit: number) =>
      buildWorktreeListingPage(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the agent listing reads only these fields.
        worktrees as unknown as RuntimeWorktreePsSummary[],
        limit,
        []
      )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host.load reads only runtime.getWorktreePs.
  const context = { runtime } as unknown as RpcContext

  const load = await HOST_LOAD_METHODS[0].handler(undefined, context)

  expect(load.agents).toEqual({ live: workspaces, working: workspaces })
})
