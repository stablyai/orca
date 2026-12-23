import { expect, it, vi } from 'vitest'
import { takePendingBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import { useAppStore } from '@/store/index'
import { createBackgroundSleepingAgentWakeDispatcher } from '../../agent-session/resume/wake-sleeping-agents-in-background'
import { gateWorktreeAgentActivation } from './worktree-agent-activation-gate'

const worktreeId = 'repo::/workspace'
const paneKey = '7d0f3a52-6c1e-4b8a-9f2d-3e5b8c1a4d70:1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'

it.each([
  { via: 'ssh:other', result: 'retry', restored: true },
  { via: 'runtime:paired', result: 'retry', restored: true },
  { via: 'ssh:other', result: 'desktop activation', restored: true },
  { via: 'ssh:other', result: 'still away', restored: false },
  { via: 'ssh:other', result: 'live session', restored: false },
  { via: 'ssh:other', result: 'unavailable inventory', restored: false }
] as const)('mobile workspace wake via $via with $result', async ({ via, result, restored }) => {
  const original = useAppStore.getState()
  const started = Promise.withResolvers<void>()
  const firstInventory = Promise.withResolvers<never[]>()
  const dispatcher = createBackgroundSleepingAgentWakeDispatcher()
  let localInventoryReads = 0
  try {
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'local',
      workspaceSessionReady: true,
      terminalStartupRestorationReady: true,
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          paneKey,
          worktreeId,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'mobile-test' },
          prompt: '',
          state: 'working',
          origin: 'live',
          capturedAt: 100,
          updatedAt: 100
        }
      }
    })
    vi.stubGlobal('window', {
      dispatchEvent: () => true,
      api: {
        runtime: {
          call: async ({ method }: { method: string }) => {
            if (method === 'layout.apply') {
              return { ok: true, result: { ok: true, result: {} } }
            }
            return { ok: true, result: { worktree: worktreeId, tabs: [] } }
          }
        },
        pty: {
          listSessions: async ({ connectionId }: { connectionId: string | null }) => {
            // The other host must not consume the local wake.
            if (connectionId !== null) {
              throw new Error('remote offline')
            }
            localInventoryReads++
            if (localInventoryReads === 1) {
              started.resolve()
              return firstInventory.promise
            }
            if (result === 'unavailable inventory') {
              throw new Error('offline')
            }
            return result === 'live session' ? [{ id: 'live', worktreeId, exiting: true }] : []
          }
        }
      }
    })
    dispatcher.request(worktreeId)
    await started.promise
    const pending = gateWorktreeAgentActivation(worktreeId)
    useAppStore.setState({ activeWorkspaceExecutionHostId: via })
    await expect(gateWorktreeAgentActivation(worktreeId)).resolves.toBe('blocked')
    if (result !== 'still away') {
      useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
    }
    if (result === 'desktop activation') {
      await expect(gateWorktreeAgentActivation(worktreeId)).resolves.toBe('resumed')
    }
    firstInventory.resolve([])
    await pending

    const state = useAppStore.getState()
    const mount = takePendingBackgroundTerminalWorktreeMount(worktreeId)
    const tabs = state.tabsByWorktree[worktreeId] ?? []
    expect(localInventoryReads).toBe(result === 'still away' ? 1 : 2)
    if (restored) {
      expect(tabs).toHaveLength(1)
      expect(mount?.tabIds).toEqual([tabs[0]!.id])
      expect(state.sleepingAgentSessionsByPaneKey[paneKey]).toBeUndefined()
    } else {
      expect(tabs).toHaveLength(0)
      expect(mount).toBeNull()
      expect(state.sleepingAgentSessionsByPaneKey[paneKey]).toBeDefined()
    }
  } finally {
    firstInventory.resolve([])
    dispatcher.dispose()
    vi.unstubAllGlobals()
    takePendingBackgroundTerminalWorktreeMount(worktreeId)
    useAppStore.setState(original)
  }
})
