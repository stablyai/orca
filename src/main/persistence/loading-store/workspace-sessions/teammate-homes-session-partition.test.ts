import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', async (original) => ({
  ...(await original<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler)
  }
}))
import {
  closeTestStores,
  createStore,
  readDataFile,
  testState
} from '../../persistence-test-harness'
import { dropInvalidWorkspaceLayoutsAtLoad } from '../../restoring-sessions/invalid-workspace-layout-purge'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION as TEAM } from '../../../../shared/workspace-session/teammate-homes-session-partition'

const K = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'bot-1', accountId: 'usr_mate' })

/** A store whose teammate opened one browser tab in their own list. */
async function storeWithTeammateTab() {
  const store = createStore()
  const applied = await store.applyLayoutCommand({ type: 'openBrowserTab', workspace: K }, [TEAM])
  expect(applied).toMatchObject({ ok: true })
  return store
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-teammate-homes-'))
})

afterEach(async () => {
  await closeTestStores()
  handlers.clear()
  rmSync(testState.dir, { recursive: true, force: true })
})

describe("the teammates' session partition", () => {
  it('survives a restart, and its writes never reach the local partition', async () => {
    const local = structuredClone(createStore().getWorkspaceSession('local'))
    const store = await storeWithTeammateTab()
    store.flush()

    const reloaded = createStore()
    const team = reloaded.getWorkspaceSession(TEAM)
    expect(team.tabGroups?.[K]).toHaveLength(1)
    expect(team.unifiedTabs?.[K]).toHaveLength(1)
    expect(reloaded.getWorkspaceSession('local')).toEqual(local)
    // No host enumeration names it: it is no machine.
    expect(reloaded.getWorkspaceSessionHostIds()).toEqual(['local'])
  })

  it('keeps its workspaces through the load purge: no repo catalog proves one gone', async () => {
    const store = await storeWithTeammateTab()
    store.flush()
    dropInvalidWorkspaceLayoutsAtLoad(store, readDataFile())
    expect(store.getWorkspaceSession(TEAM).unifiedTabs?.[K]).toHaveLength(1)
  })

  it('removes a teammate’s workspace from its partition alone', async () => {
    const store = await storeWithTeammateTab()
    const local = structuredClone(store.getWorkspaceSession('local'))
    // A person's workspace runs on this machine; removal finds its partition from the key.
    store.parts.sessions.removeWorkspaceSessionStateForWorktree(
      hostWorktreeTarget({ id: K, hostId: 'local' })
    )
    expect(store.getWorkspaceSession(TEAM).unifiedTabs?.[K] ?? []).toEqual([])
    expect(store.getWorkspaceSession('local')).toEqual(local)
  })
})
