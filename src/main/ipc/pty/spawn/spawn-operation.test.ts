// A start takes the spawn lease of the list its workspace names, on the Home it runs in: a teammate's
// own start is never refused by, nor wakes, the owner's sleep of the Home (worktree-terminal-sleep-key.ts).
import { expect, it } from 'vitest'
import { runPtySpawn } from './spawn-operation'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import type { WorktreeTerminalSpawnLeaseOptions } from '../../../runtime/terminal/stop/terminal-update-admission'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

const LEASED = new Error('leased')

async function leaseOf(worktreeId: string) {
  let leased: WorktreeTerminalSpawnLeaseOptions | undefined
  let target: unknown
  const runtime = {
    acquireWorktreeTerminalSpawn: async (
      leasedTarget: unknown,
      opts: WorktreeTerminalSpawnLeaseOptions
    ) => {
      target = leasedTarget
      leased = opts
      throw LEASED
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reaches only these deps before its lease.
  const deps = {
    runtime,
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => '/'
  } as unknown as PtyRuntimeControllerDeps
  const state = createRuntimePtySpawnState(deps, {
    cols: 80,
    rows: 24,
    worktreeId
  })
  await expect(
    runPtySpawn({
      state,
      prepare: async () => {},
      facts: () => ({ sessionId: undefined, paneKey: null }),
      commit: async () => {
        throw new Error('unreachable')
      }
    })
  ).rejects.toBe(LEASED)
  return { list: leased?.list, target }
}

it('takes the spawn lease of the list its workspace names, on the Home it runs in', async () => {
  const home = 'folder:f-1'
  const own = personWorkspaceKey({
    folderWorkspaceId: 'f-1',
    botId: 'bot-1',
    accountId: 'account-1'
  })
  expect(await leaseOf(own)).toEqual({
    list: 'teammate:bot-1:account-1',
    target: expect.objectContaining({ id: home })
  })
  expect(await leaseOf(home)).toEqual({
    list: 'host',
    target: expect.objectContaining({ id: home })
  })
})
