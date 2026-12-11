import { expect, it } from 'vitest'
import { PairedWorktreeIndex } from './paired-worktree-index'
import { pairedWorkspaceRowSource } from './paired-workspace-context'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'

const row = (branch: string) =>
  ({
    hostId: 'runtime:env-1',
    worktreeId: 'repo1::/home/dev/app',
    repoId: 'repo1',
    path: '/home/dev/app',
    branch,
    displayName: 'app'
  }) satisfies MobileRelayServerWorktreeRow

it('TC-022-1 answers the newer of the exact and coarse snapshots', () => {
  const exact = [row('main')]
  const coarse = [row('feature')]
  const source = pairedWorkspaceRowSource(
    {
      serverRows: {
        rows: (_env, _fence, mode) => (mode === 'coarse' ? coarse : exact),
        sentAt: (_env, _fence, mode) => (mode === 'coarse' ? 200 : 100)
      }
    },
    new PairedWorktreeIndex()
  )

  // A context read must not stay on the older exact snapshot's branch when a coarse one is newer.
  expect(source.rows('env-1', 'fence')?.[0]?.branch).toBe('feature')
})

it('TC-022-2 reads a class-backed row source through its own receiver', () => {
  const exactRows = [row('main')]
  const coarseRows = [row('feature')]
  class RowStore {
    private readonly snapshots = { exact: exactRows, coarse: coarseRows }
    rows(_env: string, _fence: string, mode: 'exact' | 'coarse' = 'exact') {
      return this.snapshots[mode]
    }
    sentAt(_env: string, _fence: string, mode: 'exact' | 'coarse' = 'exact') {
      return mode === 'coarse' ? 200 : 100
    }
  }
  const source = pairedWorkspaceRowSource({ serverRows: new RowStore() }, new PairedWorktreeIndex())

  // The implementations read their state through `this`; a bare method reference would throw here.
  expect(source.rows('env-1', 'fence')?.[0]?.branch).toBe('feature')
})
