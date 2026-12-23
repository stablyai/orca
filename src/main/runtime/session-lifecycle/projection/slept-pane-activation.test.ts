import { describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { WorkspaceSleepNotice } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'
import { sleptPaneAwaitsWake } from './slept-workspace-wake'

/** A headless server with one live shell pane; its provider's stops wait on `releaseStops`. */
async function headlessServerWithOnePane() {
  const { runtime, store } = setupLayoutOwnerRuntime()
  const sessions = store
  const live = new Set<string>()
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, { getAllWorktreeMeta: () => ({}), getWorktreeMeta: () => undefined })
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]]),
    // The provider inventory: every terminal spawned and not yet stopped is live.
    refreshPtyWorktreeRecordsFromController: async () => new Set(live)
  })
  let minted = 0
  // As spawn-commit-binding.ts does: a new terminal's pane binding is saved with it.
  const spawn = vi.fn(async ({ tabId, leafId }: { tabId?: string; leafId?: string }) => {
    const id = `pty-${++minted}`
    live.add(id)
    const session = sessions.getWorkspaceSession()
    const layout = tabId ? session.terminalLayoutsByTabId[tabId] : undefined
    if (tabId && leafId && layout) {
      sessions.setWorkspaceSession({
        ...session,
        terminalLayoutsByTabId: {
          ...session.terminalLayoutsByTabId,
          [tabId]: { ...layout, ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [leafId]: id } }
        }
      })
    }
    return { id }
  })
  const stops: { held: boolean; release: () => void; requested: number } = {
    held: false,
    release: () => {},
    requested: 0
  }
  runtime.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    stopAndWait: async (ptyId: string) => {
      stops.requested += 1
      if (stops.held) {
        await new Promise<void>((resolve) => (stops.release = resolve))
      }
      live.delete(ptyId)
      await runtime.onPtyExit(ptyId, 0)
      return true
    }
  })
  const terminal = await runtime.createTerminal(`id:${WORKTREE_ID}`, {})
  const { paneKey, tabId } = terminal
  if (!paneKey || !tabId) {
    throw new Error('the created terminal names no pane')
  }
  const created = { paneKey, tabId }
  const leafId = paneKey.slice(tabId.length + 1)
  const activate = (intent?: 'user' | 'automatic') =>
    runtime.activateMobileSessionTab(
      `id:${WORKTREE_ID}`,
      created.tabId,
      leafId,
      intent ? { intent, person: 'owner' } : { person: 'owner' }
    )
  const paneState = async () => {
    const tab = (await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)).tabs[0]
    return tab?.type === 'terminal' ? { status: tab.status, ptyId: tab.ptyId } : null
  }
  return { runtime, sessions, spawn, stops, created, activate, paneState }
}

describe('opening a pane while its server is putting it to sleep', () => {
  // Old clients send no intent; the host treats that as the user's open.
  it.each(['user', undefined] as const)(
    'with intent %s waits the sleep out, then wakes the pane into a new terminal',
    async (intent) => {
      const server = await headlessServerWithOnePane()
      server.stops.held = true
      const sleep = server.runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
      await vi.waitFor(() => expect(server.stops.requested).toBe(1))
      let opened = false
      const open = server.activate(intent).then(() => (opened = true))
      for (let turn = 0; turn < 20; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      expect(opened).toBe(false)
      server.stops.release()
      await sleep
      await open
      expect(server.spawn).toHaveBeenCalledTimes(2)
      expect(await server.paneState()).toEqual({ status: 'ready', ptyId: 'pty-2' })
    }
  )

  it('as an automatic probe neither waits nor wakes it', async () => {
    const server = await headlessServerWithOnePane()
    server.stops.held = true
    const sleep = server.runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
    await vi.waitFor(() => expect(server.stops.requested).toBe(1))
    await server.activate('automatic')
    server.stops.release()
    await sleep
    expect(server.spawn).toHaveBeenCalledTimes(1)
    expect(await server.paneState()).toEqual({ status: 'pending-handle', ptyId: 'pty-1' })
  })

  it('does not restart a live pane that still carries a sleep record', async () => {
    const server = await headlessServerWithOnePane()
    const { paneKey, tabId } = server.created
    const record: SleepingAgentSessionRecord = {
      paneKey,
      tabId,
      worktreeId: WORKTREE_ID,
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'conversation' },
      prompt: 'resume',
      state: 'done',
      origin: 'worktree-sleep',
      capturedAt: 1,
      updatedAt: 1
    }
    const session = server.sessions.getWorkspaceSession()
    server.sessions.setWorkspaceSession({
      ...session,
      sleepingAgentSessionsByPaneKey: { [paneKey]: record }
    })
    await server.activate('user')
    await server.activate()
    expect(server.spawn).toHaveBeenCalledTimes(1)
    expect(await server.paneState()).toEqual({ status: 'ready', ptyId: 'pty-1' })
  })

  it('treats a pane with a sleep record and no connected terminal as awaiting wake', async () => {
    const server = await headlessServerWithOnePane()
    const { paneKey, tabId } = server.created
    const leafId = paneKey.slice(tabId.length + 1)
    const record: SleepingAgentSessionRecord = {
      paneKey,
      tabId,
      worktreeId: WORKTREE_ID,
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'conversation' },
      prompt: 'resume',
      state: 'done',
      origin: 'worktree-sleep',
      capturedAt: 1,
      updatedAt: 1
    }
    const session = {
      ...server.sessions.getWorkspaceSession(),
      sleepingAgentSessionsByPaneKey: { [paneKey]: record }
    }
    const pane = { worktreeId: WORKTREE_ID, tabId, leafId }

    expect(sleptPaneAwaitsWake(session, pane, new Map())).toBe(true)
  })
})

describe('a sleep that is no longer wanted', () => {
  // A viewer can attach while the resume records are captured, after the first check.
  it('stops nothing when it turns unwanted during the resume capture', async () => {
    const server = await headlessServerWithOnePane()
    let asks = 0
    const result = await server.runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      soleLivePtyId: 'pty-1',
      stillWanted: () => ++asks === 1
    })
    expect(server.stops.requested).toBe(0)
    expect(result.stoppedPtyIds).toEqual([])
  })
})

describe('releasing a chat worker by sleeping its workspace', () => {
  it('leaves a terminal opened after the release checked the workspace running and awake', async () => {
    const { runtime, stops, paneState } = await headlessServerWithOnePane()
    const suspendVm = vi.fn(async () => {})
    const ended: unknown[] = []
    Object.assign(runtime, {
      workspaceSleepPlatform: { ownsVm: () => true, suspendVm },
      notifyWorkspaceSleep: (notice: WorkspaceSleepNotice) =>
        notice.phase === 'ended' && ended.push(notice.slept)
    })

    const [outcome] = await runtime.sleepWorkspaces({
      targets: [{ worktreeId: WORKTREE_ID, terminalHost: { kind: 'self' }, chatHosts: [] }],
      workerRelease: { stopped: false }
    })

    expect(outcome.failure).toBeDefined()
    expect(stops.requested).toBe(0)
    expect(await paneState()).toEqual({ status: 'ready', ptyId: 'pty-1' })
    expect(ended).toEqual([false])
    expect(suspendVm).not.toHaveBeenCalled()
  })
})
