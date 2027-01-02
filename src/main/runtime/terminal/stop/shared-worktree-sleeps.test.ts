import { expect, it } from 'vitest'
import { SharedWorktreeSleeps } from './shared-worktree-sleeps'
import type { WorktreeTerminalSleep } from './worktree-terminal-sleep'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { sleptNothing } from './worktree-terminal-sleep-result'

it('runs a guarded sleep on its own, never joining a full sleep that skips its guard', async () => {
  const fullSleep = Promise.withResolvers<ReturnType<typeof sleptNothing>>()
  const calls: (object | undefined)[] = []
  const terminalSleep: Pick<WorktreeTerminalSleep, 'sleep'> = {
    sleep: (_worktree, _scope, options) => {
      calls.push(options)
      return options ? Promise.resolve(sleptNothing(['pty-run'])) : fullSleep.promise
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sleep scoping reads only id and repoId
  const worktree = { id: 'wt', repoId: 'repo' } as ResolvedWorktree
  const sleeps = new SharedWorktreeSleeps(
    {
      getRepos: () => [],
      resolveWorkspaceSelector: async () => worktree,
      savedLocalWorktree: () => null
    },
    terminalSleep
  )
  const full = sleeps.sleep('id:wt')
  const stillWanted = (): boolean => false
  const guarded = await sleeps.sleep('id:wt', { soleLivePtyId: 'pty-run', stillWanted })
  expect(guarded.livePtyIds).toEqual(['pty-run'])
  expect(calls).toEqual([undefined, { soleLivePtyId: 'pty-run', stillWanted }])
  fullSleep.resolve(sleptNothing())
  await full
})
