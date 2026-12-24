// A start takes the spawn lease of the list its workspace names, on the Home it runs in: a teammate's
// own start is never refused by, nor wakes, the owner's sleep of the Home (worktree-terminal-sleep-key.ts).
import { expect, it } from 'vitest'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import { LocalPtyHostShuttingDownError } from '../provider/local-startup-promises'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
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

it('cannot steal a plain restore binding after the worktree lease yields', async () => {
  const windowOwnership = new WindowOwnershipService()
  let held = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore is refused at the worktree lease boundary.
  const deps = {
    runtime: {
      windowOwnership,
      acquireWorktreeTerminalSpawn: async () => {
        held = false
        return () => {}
      }
    },
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => '/'
  } as unknown as PtyRuntimeControllerDeps
  const state = createRuntimePtySpawnState(deps, {
    cols: 80,
    rows: 24,
    worktreeId: 'folder:f-1',
    sessionId: 'saved'
  })
  const validateAttach = () => {
    if (!held) {
      throw new Error('terminal_pane_owner_changed')
    }
  }
  await expect(
    runPtySpawn({
      state,
      prepare: async () => {},
      adoption: () => ({ renderer: true, validateAttach }),
      facts: () => ({ sessionId: 'saved', paneKey: null, validateDispatch: validateAttach }),
      commit: async () => {
        throw new Error('unreachable')
      }
    })
  ).rejects.toThrow('terminal_pane_owner_changed')
  expect(windowOwnership.hasPtyBinding('saved')).toBe(false)
})

function freshSpawnState() {
  const windowOwnership = new WindowOwnershipService()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these starts stop before reaching the provider.
  const deps = {
    runtime: { windowOwnership },
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => '/'
  } as unknown as PtyRuntimeControllerDeps
  const state = createRuntimePtySpawnState(deps, { cols: 80, rows: 24, worktreeId: 'folder:f-1' })
  return { state, windowOwnership }
}

it('leaves no minted binding after a pending quit cancels dispatch and is vetoed', async () => {
  const { state, windowOwnership } = freshSpawnState()
  try {
    await expect(
      runPtySpawn({
        state,
        prepare: async () => {
          state.ownsNewIncarnation = true
          state.effectiveSessionAppId = 'canceled'
          markHostQuitPending()
        },
        facts: () => ({ sessionId: 'canceled', paneKey: null }),
        commit: async () => {
          throw new Error('unreachable')
        }
      })
    ).rejects.toBeInstanceOf(LocalPtyHostShuttingDownError)
  } finally {
    clearHostQuitPending()
  }
  expect(windowOwnership.hasPtyBinding('canceled')).toBe(false)
})

it('drops the first provider’s minted binding even if retry preparation fails', async () => {
  const { state, windowOwnership } = freshSpawnState()
  const retry = new Error('retry refused')
  await expect(
    runPtySpawn({
      state,
      prepare: async () => {
        if (state.ownsNewIncarnation) {
          throw retry
        }
        state.provider = new LocalPtyProvider()
        state.ownsNewIncarnation = true
        state.effectiveSessionAppId = 'orphan'
      },
      facts: () => ({ sessionId: 'orphan', paneKey: null }),
      commit: async () => {
        throw new Error('unreachable')
      }
    })
  ).rejects.toBe(retry)
  expect(windowOwnership.hasPtyBinding('orphan')).toBe(false)
})

it('applies team rules after the worktree lease, right before the provider starts', async () => {
  const order: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start is refused at the provider boundary.
  const deps = {
    runtime: {
      acquireWorktreeTerminalSpawn: async () => {
        order.push('lease')
        return () => {}
      }
    },
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => '/'
  } as unknown as PtyRuntimeControllerDeps
  const state = createRuntimePtySpawnState(deps, { cols: 80, rows: 24, worktreeId: 'folder:f-1' })
  // Not the registered local provider, which a start on this computer must match.
  state.args.connectionId = 'ssh-1'
  state.applyTeamRules = () => void order.push('rules')
  state.provider.spawn = async () => {
    order.push('spawn')
    throw LEASED
  }
  await expect(
    runPtySpawn({
      state,
      prepare: async () => {},
      facts: () => ({ sessionId: undefined, paneKey: null }),
      commit: async () => {
        throw new Error('unreachable')
      }
    })
  ).rejects.toThrow('leased')
  expect(order).toEqual(['lease', 'rules', 'spawn'])
})
