import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0', isPackaged: false },
  ipcMain: {
    handle: () => {},
    removeHandler: () => {},
    on: () => {},
    removeAllListeners: () => {}
  }
}))

import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { getEnvironmentStorePath } from '../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { setSharedHosts } from '../../../shared/remote-runtime/pairing/shared-host-keys'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore
} from '../../bots/shared-with-me/shared-bot-host-store'
import { keptSharedHostRegistry } from '../../bots/shared-with-me/shared-bot-host-key'
import { SharedBotHosts } from '../../bots/shared-with-me/shared-bot-hosts'
import type { MineShare } from '../../bots/shared-with-me/shared-bot-pairing'
import type { SharedBotsCloud } from '../../bots/shared-with-me/shared-bots-cloud'
import {
  registerRuntimeEnvironmentHandlers,
  retireStateOfEndedSharedHosts
} from './runtime-environments'

const WORKSPACE = 'folder:555ad402-d19d-41c0-8bd5-f440de57d16b'
const SELECTED = 'web-terminal-689a4158-7a43-483b-97a2-10d3384fbd21'
const PAIRED = 'paired-server'
const GONE = 'removed-server'

/** This window's own tabs on a host: the second terminal selected, in a one-group layout. */
function savedSelection() {
  return {
    ...getDefaultWorkspaceSession(),
    activeWorktreeId: WORKSPACE,
    activeTabIdByWorktree: { [WORKSPACE]: SELECTED },
    activeTabTypeByWorktree: { [WORKSPACE]: 'terminal' as const },
    tabsByWorktree: {
      [WORKSPACE]: ['web-terminal-first', SELECTED].map((id, index) => ({
        id,
        ptyId: null,
        worktreeId: WORKSPACE,
        title: `Terminal ${index + 1}`,
        customTitle: null,
        color: null,
        sortOrder: index,
        createdAt: 1_796_090_860_197 + index
      }))
    }
  }
}

/** A restart: every host's tabs saved, then read back by a fresh store that runs startup cleanup. */
async function restartWith(
  sharedHostsFile: (entry: ReturnType<typeof newSharedBotHostEntry>) => Promise<void>
) {
  const kept = new SharedBotHostStore(testState.dir)
  const entry = newSharedBotHostEntry({
    shareId: 'share_1',
    botId: 'bot-1',
    botName: 'Builder',
    ownerName: 'Owner'
  })
  await sharedHostsFile(entry)
  // A future-format record still names a saved paired server.
  writeFileSync(
    getEnvironmentStorePath(testState.dir),
    JSON.stringify({ version: 1, environments: [{ id: PAIRED, kind: 'future' }] })
  )
  const before = createStore()
  for (const environmentId of [entry.environmentId, PAIRED, GONE]) {
    before.setWorkspaceSession(savedSelection(), toRuntimeExecutionHostId(environmentId))
  }
  before.flush()
  await closeTestStores()

  const loaded = kept.load()
  setSharedHosts(
    keptSharedHostRegistry(
      kept,
      () => kept.list(),
      () => loaded
    )
  )
  const store = createStore()
  await registerRuntimeEnvironmentHandlers(store, () => null, Promise.resolve())
  const session = (environmentId: string) =>
    store.getWorkspaceSession(toRuntimeExecutionHostId(environmentId))
  return { shared: session(entry.environmentId), session }
}

describe('startup cleanup of removed hosts', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-shared-host-retention-'))
  })
  afterEach(async () => {
    await closeTestStores()
    setSharedHosts(null)
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it("keeps a shared agent's tabs and selection across a restart, like a paired server's", async () => {
    const { shared, session } = await restartWith(async (entry) => {
      // The share has no offer yet: it is kept all the same.
      const kept = new SharedBotHostStore(testState.dir)
      await kept.load()
      kept.put(entry)
      await kept.flushed()
    })

    expect(shared.activeTabIdByWorktree?.[WORKSPACE]).toBe(SELECTED)
    expect(shared.tabsByWorktree[WORKSPACE]?.map((tab) => tab.createdAt)).toEqual([
      1_796_090_860_197, 1_796_090_860_198
    ])
    expect(session(PAIRED).activeTabIdByWorktree?.[WORKSPACE]).toBe(SELECTED)
    expect(session(GONE).activeTabIdByWorktree?.[WORKSPACE]).toBeUndefined()
  })

  it('removes nothing when the kept shares cannot all be read', async () => {
    const { shared, session } = await restartWith(async () => {
      writeFileSync(join(testState.dir, SHARED_BOT_HOSTS_FILENAME), '{"v":1,"shares":[{"bad":1}]}')
    })

    expect(shared.activeTabIdByWorktree?.[WORKSPACE]).toBe(SELECTED)
    expect(session(GONE).activeTabIdByWorktree?.[WORKSPACE]).toBe(SELECTED)
    expect(session(PAIRED).activeTabIdByWorktree?.[WORKSPACE]).toBe(SELECTED)
  })

  it("drops a share's saved tabs when it ends, though no paired server was ever saved", async () => {
    let mine: MineShare[] = [
      {
        shareId: 'share_1',
        botId: 'bot-1',
        botName: 'Builder',
        ownerName: 'Owner',
        hostOnline: true,
        state: 'ready',
        held: []
      }
    ]
    const cloud: SharedBotsCloud = {
      mine: async () => ({ ok: true, value: { v: 1, shares: mine } }),
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    // As the desktop's shared-agents owner (registerSharedBotHostsHandlers) wires it.
    const hosts = new SharedBotHosts({
      userDataPath: testState.dir,
      account: () => 'ada',
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })
    hosts.store.onRemoved(() => void retireStateOfEndedSharedHosts())
    await hosts.refresh()
    const shared = toRuntimeExecutionHostId(hosts.views()[0]!.environmentId)
    setSharedHosts(
      keptSharedHostRegistry(
        hosts.store,
        () => hosts.listed(),
        () => hosts.ready()
      )
    )
    const store = createStore()
    store.setWorkspaceSession(savedSelection(), shared)
    store.setWorkspaceSession(savedSelection(), toRuntimeExecutionHostId(GONE))

    await registerRuntimeEnvironmentHandlers(store, () => null, Promise.resolve())
    expect(store.getWorkspaceSessionHostIds()).toContain(shared)
    expect(store.getWorkspaceSessionHostIds()).not.toContain(toRuntimeExecutionHostId(GONE))

    mine = []
    await hosts.refresh()
    hosts.stop()
    await vi.waitFor(() => expect(store.getWorkspaceSessionHostIds()).not.toContain(shared))
  })
})
