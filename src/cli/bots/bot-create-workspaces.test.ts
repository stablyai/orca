import { afterEach, expect, it, vi } from 'vitest'
import type { HandedWorkspace } from '../../shared/bots/workspaces/bot-made-for-workspaces'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { RuntimeClient } from '../runtime/client'
import { handedWorkspacesOf } from './bot-create-workspaces'

vi.mock('../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [
    { id: 'mini-id', name: 'mini' },
    { id: 'laptop-id', name: 'laptop' }
  ]
}))

afterEach(() => {
  vi.useRealTimers()
})

function row(worktreeId: string): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only a row's id, name and host
  return { worktreeId, displayName: 'payments' } as RuntimeWorktreePsSummary
}

/** Resolves `selector` when `mini` has "payments" and `laptop` answers with `laptopRows`, fails (null), stalls or cuts its list off. */
async function resolveWith(
  selector: string,
  laptopRows: RuntimeWorktreePsSummary[] | null | 'stalls' | 'truncated'
): Promise<PromiseSettledResult<HandedWorkspace[]>> {
  vi.useFakeTimers()
  const client = new RuntimeClient('/unused')
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'local-worktree-ps',
    ok: true,
    result: {
      worktrees: [],
      hostScope: {
        hostIds: ['local'],
        // Neither the SSH host nor the unsaved server can be asked.
        omittedHostIds: ['ssh:box', 'runtime:gone-id', 'runtime:mini-id', 'runtime:laptop-id']
      }
    },
    _meta: { runtimeId: 'local' }
  })
  const pending = Promise.allSettled([
    handedWorkspacesOf(client, [selector], async (hostId) => {
      const worktrees =
        hostId === 'runtime:mini-id'
          ? [row('repo-a::/a')]
          : hostId === 'runtime:laptop-id'
            ? laptopRows === 'truncated'
              ? []
              : laptopRows
            : null
      if (worktrees === 'stalls') {
        return await new Promise<never>(() => {})
      }
      return (
        worktrees && {
          worktrees: worktrees.map((entry) => ({ ...entry, hostId })),
          totalCount: worktrees.length,
          truncated: hostId === 'runtime:laptop-id' && laptopRows === 'truncated'
        }
      )
    })
  ])
  await vi.runAllTimersAsync()
  return (await pending)[0]
}

it.each([
  { laptop: 'has none', rows: [], selector: 'name:payments', ids: ['repo-a::/a'] },
  { laptop: 'stalls', rows: 'stalls', selector: 'id:repo-a::/a', ids: ['repo-a::/a'] },
  { laptop: 'stalls', rows: 'stalls', selector: 'repo-a::/a', ids: ['repo-a::/a'] }
] as const)('accepts $selector when the other server $laptop', async ({ rows, selector, ids }) => {
  expect(await resolveWith(selector, rows === 'stalls' ? rows : [...rows])).toEqual({
    status: 'fulfilled',
    value: ids.map((id) => ({ id, name: 'payments' }))
  })
})

it.each([
  { laptop: 'stalls', rows: 'stalls', forms: ['id:repo-a::/a'] },
  { laptop: 'cuts its list off', rows: 'truncated', forms: ['id:repo-a::/a'] },
  { laptop: 'fails', rows: null, forms: ['id:repo-a::/a'] },
  { laptop: 'has it too', rows: [row('repo-b::/b')], forms: ['id:repo-a::/a', 'id:repo-b::/b'] }
] as const)('refuses a name when the other server $laptop', async ({ rows, forms }) => {
  const laptopRows = rows === null || typeof rows === 'string' ? rows : [...rows]
  for (const selector of ['name:payments', 'payments']) {
    expect(await resolveWith(selector, laptopRows)).toMatchObject({
      status: 'rejected',
      reason: { code: 'selector_ambiguous', data: { validSelectorForms: forms } }
    })
  }
})
