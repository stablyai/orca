import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { SESSION_TAB_MUTATION_METHODS } from '../../rpc/methods/session-tabs/session-tab-mutation-methods'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'

// Switch off: exercises the shipped window-owned path where STA-22536 regressed.
vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

async function createActivationHarness() {
  const { runtime, store } = setupLayoutOwnerRuntime()
  const focusTerminal = vi.fn()
  runtime.setNotifier({
    worktreesChanged: vi.fn(),
    reposChanged: vi.fn(),
    activateWorktree: vi.fn(),
    createTerminal: vi.fn(),
    splitTerminal: vi.fn(),
    renameTerminal: vi.fn(),
    focusTerminal,
    closeTerminal: vi.fn(),
    terminalFitOverrideChanged: vi.fn(),
    terminalDriverChanged: vi.fn()
  })

  const live = new Set<string>()
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, { getAllWorktreeMeta: () => ({}), getWorktreeMeta: () => undefined })
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]]),
    refreshPtyWorktreeRecordsFromController: async () => new Set(live)
  })

  let minted = 0
  const spawn = vi.fn(
    async ({
      tabId,
      leafId,
      refuseSleptWorktree,
      signal
    }: {
      tabId?: string
      leafId?: string
      refuseSleptWorktree?: boolean
      signal?: AbortSignal
    }) => {
      const releaseSpawn = await runtime.acquireWorktreeTerminalSpawn(
        hostWorktreeTarget({ id: WORKTREE_ID, hostId: LOCAL_EXECUTION_HOST_ID }),
        { refuseSleptWorktree, signal }
      )
      try {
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
      } finally {
        releaseSpawn()
      }
    }
  )

  const stopGate: { held: boolean; releases: (() => void)[]; requested: number } = {
    held: false,
    releases: [],
    requested: 0
  }

  runtime.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    stopAndWait: async (ptyId: string) => {
      stopGate.requested += 1
      if (stopGate.held) {
        await new Promise<void>((resolve) => {
          stopGate.releases.push(resolve)
        })
      }
      live.delete(ptyId)
      await runtime.onPtyExit(ptyId, 0)
      return true
    }
  })

  const created = await runtime.createTerminal(`id:${WORKTREE_ID}`, {})
  const tabId = created.tabId!
  const leafId = created.paneKey!.slice(tabId.length + 1)

  const wokenEvents: unknown[] = []
  runtime.onClientEvent((event) => {
    if (event.type === 'worktreeTerminalSleepState' && event.phase === 'woken') {
      wokenEvents.push(event)
    }
  })

  const peerFrames: RuntimeMobileSessionTabsResult[] = []
  const unsubPeer = runtime.onMobileSessionTabsChanged(
    (frame) => peerFrames.push(frame),
    'desktop-peer',
    'runtime'
  )

  const dispatcher = new RpcDispatcher({
    runtime,
    methods: SESSION_TAB_MUTATION_METHODS
  })

  const holdExclusiveLock = async (): Promise<() => void> => {
    let release!: () => void
    let acquired!: () => void
    const ready = new Promise<void>((resolve) => {
      acquired = resolve
    })
    Object.assign(runtime, {
      resolveGitWorktreeSelector: async () => {
        acquired()
        await new Promise<void>((resolve) => {
          release = resolve
        })
        return resolved
      }
    })
    const adopting = runtime
      .adoptTerminalOrphans({
        worktree: `id:${WORKTREE_ID}`,
        expectedTopologyRevision: 0,
        claims: [
          {
            terminal: created.handle,
            ptyId: created.ptyId!,
            incarnationId: 'inc-1',
            tabId,
            leafId
          }
        ]
      })
      .catch(() => {})
    await ready
    return () => {
      release()
      void adopting
    }
  }

  const paneState = async () => {
    const tab = (await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)).tabs[0]
    return tab?.type === 'terminal' ? { status: tab.status, ptyId: tab.ptyId } : null
  }

  return {
    runtime,
    dispatcher,
    spawn,
    stopGate,
    focusTerminal,
    wokenEvents,
    peerFrames,
    tabId,
    leafId,
    holdExclusiveLock,
    paneState,
    cleanup: unsubPeer
  }
}

describe('session.tabs.activate worktree lock handling (STA-22536)', () => {
  it('does not delay ready-tab activations behind a non-sleep exclusive lock hold', async () => {
    const h = await createActivationHarness()
    const releaseLock = await h.holdExclusiveLock()
    try {
      for (const intent of ['user', undefined] as const) {
        const response = await h.dispatcher.dispatch(
          {
            id: `req-ready-${String(intent)}`,
            authToken: 'tok',
            method: 'session.tabs.activate',
            params: {
              worktree: `id:${WORKTREE_ID}`,
              tabId: h.tabId,
              leafId: h.leafId,
              navigation: 'caller',
              notifyClients: false,
              ...(intent ? { intent } : {})
            }
          },
          { clientKind: 'mobile', pairedDeviceId: 'phone-1' }
        )
        expect(response.ok).toBe(true)
      }
      expect(h.spawn).toHaveBeenCalledTimes(1)
    } finally {
      releaseLock()
      h.cleanup()
    }
  })

  it('aborts a queued activation when the caller disconnects without spawning, waking, or focusing', async () => {
    const h = await createActivationHarness()
    try {
      h.stopGate.held = true
      const sleep = h.runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
      await vi.waitFor(() => expect(h.stopGate.requested).toBe(1))

      const mobileAbort = new AbortController()
      const mobileRpc = h.dispatcher.dispatch(
        {
          id: 'req-abort-mobile',
          authToken: 'tok',
          method: 'session.tabs.activate',
          params: {
            worktree: `id:${WORKTREE_ID}`,
            tabId: h.tabId,
            leafId: h.leafId,
            navigation: 'caller',
            notifyClients: false,
            intent: 'user'
          }
        },
        { clientKind: 'mobile', pairedDeviceId: 'phone-1', signal: mobileAbort.signal }
      )

      const hostAbort = new AbortController()
      const hostRpc = h.dispatcher.dispatch(
        {
          id: 'req-abort-host',
          authToken: 'tok',
          method: 'session.tabs.activate',
          params: {
            worktree: `id:${WORKTREE_ID}`,
            tabId: h.tabId,
            leafId: h.leafId
          }
        },
        { signal: hostAbort.signal }
      )

      await new Promise((resolve) => setTimeout(resolve, 25))
      mobileAbort.abort()
      hostAbort.abort()

      const [mobileRes, hostRes] = await Promise.all([mobileRpc, hostRpc])
      expect(mobileRes.ok).toBe(false)
      expect(hostRes.ok).toBe(false)
      if (!mobileRes.ok) {
        expect(mobileRes.error.code).toBe('request_aborted')
      }
      if (!hostRes.ok) {
        expect(hostRes.error.code).toBe('request_aborted')
      }

      for (const release of h.stopGate.releases) {
        release()
      }
      await sleep

      expect(h.spawn).toHaveBeenCalledTimes(1)
      expect(h.wokenEvents).toHaveLength(0)
      expect(h.focusTerminal).not.toHaveBeenCalled()
      expect(h.peerFrames.filter((frame) => frame.navigationIntent === 'follow')).toHaveLength(0)
      expect(await h.paneState()).toEqual({ status: 'pending-handle', ptyId: 'pty-1' })
    } finally {
      h.cleanup()
    }
  })

  it.each(['ready', 'pending'] as const)(
    'does not resurrect a %s tab closed by closeAll while an activation runs concurrently',
    async (initialState) => {
      const h = await createActivationHarness()
      try {
        h.runtime.closeHostWindow()
        if (initialState === 'pending') {
          await h.runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
          expect(await h.paneState()).toEqual({ status: 'pending-handle', ptyId: 'pty-1' })
        }

        const origCloseTab = h.runtime.closeMobileSessionTab.bind(h.runtime)
        let releaseCloseTab!: () => void
        let enteredCloseTab!: () => void
        const closeTabStarted = new Promise<void>((resolve) => {
          enteredCloseTab = resolve
        })
        h.runtime.closeMobileSessionTab = async (...args) => {
          enteredCloseTab()
          await new Promise<void>((resolve) => {
            releaseCloseTab = resolve
          })
          return origCloseTab(...args)
        }

        const closeAll = h.runtime.closeTerminalsForWorktree(`id:${WORKTREE_ID}`)
        await closeTabStarted

        const rpc = h.dispatcher.dispatch(
          {
            id: `req-behind-close-all-${initialState}`,
            authToken: 'tok',
            method: 'session.tabs.activate',
            params: {
              worktree: `id:${WORKTREE_ID}`,
              tabId: h.tabId,
              leafId: h.leafId,
              navigation: 'caller',
              notifyClients: false,
              intent: 'user'
            }
          },
          { clientKind: 'mobile', pairedDeviceId: 'phone-1' }
        )

        await new Promise((resolve) => setTimeout(resolve, 25))
        releaseCloseTab()

        const [closeResult, activateRes] = await Promise.all([closeAll, rpc])
        expect(closeResult.closed).toBe(1)
        if (initialState === 'pending') {
          expect(activateRes.ok).toBe(false)
        }
        expect(h.spawn).toHaveBeenCalledTimes(1)
        expect((await h.runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)).tabs).toHaveLength(0)
      } finally {
        h.cleanup()
      }
    }
  )

  it('still waits for an in-flight sleep and spawns a new PTY once the sleep finishes', async () => {
    const h = await createActivationHarness()
    try {
      h.stopGate.held = true
      const sleep = h.runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
      await vi.waitFor(() => expect(h.stopGate.requested).toBe(1))

      let settled = false
      const rpc = h.dispatcher
        .dispatch(
          {
            id: 'req-wait-sleep',
            authToken: 'tok',
            method: 'session.tabs.activate',
            params: {
              worktree: `id:${WORKTREE_ID}`,
              tabId: h.tabId,
              leafId: h.leafId,
              navigation: 'caller',
              notifyClients: false,
              intent: 'user'
            }
          },
          { clientKind: 'mobile', pairedDeviceId: 'phone-1' }
        )
        .then((response) => {
          settled = true
          return response
        })

      for (let turn = 0; turn < 20; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      expect(settled).toBe(false)

      for (const release of h.stopGate.releases) {
        release()
      }
      await sleep
      const response = await rpc

      expect(response.ok).toBe(true)
      expect(h.spawn).toHaveBeenCalledTimes(2)
      expect(h.wokenEvents).toHaveLength(1)
      expect(await h.paneState()).toEqual({ status: 'ready', ptyId: 'pty-2' })
    } finally {
      h.cleanup()
    }
  })
})
