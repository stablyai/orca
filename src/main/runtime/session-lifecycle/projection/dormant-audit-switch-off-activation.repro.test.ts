import { describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

async function setupSwitchOffRuntime() {
  const { runtime, store } = setupLayoutOwnerRuntime()
  const live = new Set<string>()
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, { getAllWorktreeMeta: () => ({}), getWorktreeMeta: () => undefined })
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]]),
    refreshPtyWorktreeRecordsFromController: async () => new Set(live)
  })
  let minted = 0
  const spawn = vi.fn(async ({ tabId, leafId }: { tabId?: string; leafId?: string }) => {
    const id = `pty-${++minted}`
    live.add(id)
    const session = store.getWorkspaceSession()
    const layout = tabId ? session.terminalLayoutsByTabId[tabId] : undefined
    if (tabId && leafId && layout) {
      store.setWorkspaceSession({
        ...session,
        terminalLayoutsByTabId: {
          ...session.terminalLayoutsByTabId,
          [tabId]: { ...layout, ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [leafId]: id } }
        }
      })
    }
    return { id }
  })
  const stops = { held: false, release: () => {}, requested: 0 }
  runtime.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    stopAndWait: async (ptyId: string) => {
      stops.requested += 1
      if (stops.held) {
        await new Promise<void>((resolve) => {
          stops.release = resolve
        })
      }
      live.delete(ptyId)
      await runtime.onPtyExit(ptyId, 0)
      return true
    }
  })
  return { runtime, store, live, spawn, stops }
}

describe('switch-off parity: activateMobileSessionTab', () => {
  it('does not materialize/respawn an already-ready window tab whose persisted store binding lags behind the live PTY', async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    const { runtime, store, live, spawn } = await setupSwitchOffRuntime()
    const created = await runtime.createTerminal(`id:${WORKTREE_ID}`, {})
    const tabId = created.tabId!
    const leafId = created.paneKey!.slice(tabId.length + 1)
    const paneKey = created.paneKey!

    const staleRecord: SleepingAgentSessionRecord = {
      paneKey,
      tabId,
      worktreeId: WORKTREE_ID,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session-abc' },
      prompt: 'resume',
      state: 'done',
      origin: 'worktree-sleep',
      capturedAt: 1,
      updatedAt: 1
    }
    const session = store.getWorkspaceSession()
    const layout = session.terminalLayoutsByTabId[tabId]!
    store.setWorkspaceSession({
      ...session,
      terminalLayoutsByTabId: {
        ...session.terminalLayoutsByTabId,
        [tabId]: {
          ...layout,
          ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [leafId]: 'pty-stale-disconnected' }
        }
      },
      sleepingAgentSessionsByPaneKey: { [paneKey]: staleRecord }
    })

    expect(live.has('pty-1')).toBe(true)
    const before = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    const readyTab = before.tabs.find((t) => t.type === 'terminal' && t.parentTabId === tabId)
    expect(readyTab?.type === 'terminal' && readyTab.status).toBe('ready')
    expect(readyTab?.type === 'terminal' && readyTab.ptyId).toBe('pty-1')
    expect(spawn).toHaveBeenCalledTimes(1)

    await runtime.activateMobileSessionTab(`id:${WORKTREE_ID}`, tabId, leafId, {
      intent: 'user',
      navigation: 'caller',
      person: 'owner'
    })

    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('does not stall ready-tab activation behind an in-flight worktree sleep lock', async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    const { runtime, stops } = await setupSwitchOffRuntime()
    const first = await runtime.createTerminal(`id:${WORKTREE_ID}`, {})
    const tabId = first.tabId!
    const leafId = first.paneKey!.slice(tabId.length + 1)

    stops.held = true
    const sleepPromise = runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
    await vi.waitFor(() => expect(stops.requested).toBe(1))

    let activated = false
    const activatePromise = runtime
      .activateMobileSessionTab(`id:${WORKTREE_ID}`, tabId, leafId, {
        intent: 'user',
        navigation: 'caller',
        person: 'owner'
      })
      .then(() => {
        activated = true
      })

    for (let turn = 0; turn < 10; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    const stalledBehindSleepLock = !activated

    stops.release()
    await sleepPromise
    await activatePromise

    expect(stalledBehindSleepLock).toBe(false)
  })
})
