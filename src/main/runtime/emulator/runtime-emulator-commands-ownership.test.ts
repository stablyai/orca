import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import { setRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import {
  RuntimeEmulatorCommands,
  type RuntimeEmulatorCommandHost
} from './runtime-emulator-commands'

const WORKTREE_ID = 'repo-a::/work/wt-1'

const SESSION_INFO: EmulatorSessionInfo = {
  deviceUdid: 'SIM-UDID-1',
  streamUrl: 'http://127.0.0.1:4100/stream',
  wsUrl: 'ws://127.0.0.1:4100/ws',
  backend: 'ios'
}

function createHarness(overrides?: {
  ownerWindowKey?: string
  bridge?: Partial<EmulatorBridge>
  notifyEmulatorAutoAttach?: (worktreeId: string, info: EmulatorSessionInfo) => boolean
  notifyEmulatorPaneFocus?: (worktreeId: string) => boolean
}) {
  const shutdownActiveManagedForWorktree = vi.fn(async () => SESSION_INFO.deviceUdid)
  const shutdown = vi.fn(async () => SESSION_INFO.deviceUdid)
  const getReusableActiveForWorktree = vi.fn(async () => SESSION_INFO)
  const getActiveForWorktree = vi.fn(() => SESSION_INFO)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal EmulatorBridge double for ownership-routing tests.
  const bridge = {
    getActiveForWorktree,
    getReusableActiveForWorktree,
    shutdownActiveManagedForWorktree,
    shutdown,
    ...overrides?.bridge
  } as unknown as EmulatorBridge

  let ownerWindowKey = overrides?.ownerWindowKey ?? 'main'
  const host: RuntimeEmulatorCommandHost = {
    getEmulatorBridge: () => bridge,
    resolveEmulatorWorkspaceId: async (selector) => selector,
    resolveEmulatorCleanupWorkspaceId: async (selector) => selector,
    getAuthoritativeWindowId: () => 1,
    ownerWindowKeyForWorkspace: () => ownerWindowKey,
    ...(overrides?.notifyEmulatorAutoAttach
      ? { notifyEmulatorAutoAttach: overrides.notifyEmulatorAutoAttach }
      : {}),
    ...(overrides?.notifyEmulatorPaneFocus
      ? { notifyEmulatorPaneFocus: overrides.notifyEmulatorPaneFocus }
      : {}),
    getSettings: () => ({ mobileEmulatorEnabled: true })
  }

  return {
    commands: new RuntimeEmulatorCommands(host),
    setOwnerWindowKey: (next: string) => {
      ownerWindowKey = next
    },
    shutdownActiveManagedForWorktree,
    shutdown
  }
}

describe('RuntimeEmulatorCommands multi-window ownership', () => {
  afterEach(() => {
    setRuntimeDesktopSurface(null)
  })

  it('ignores managedOnly shutdown from a window that no longer owns the moved workspace', async () => {
    const h = createHarness({ ownerWindowKey: 'win-popout' })

    const ignored = await h.commands.emulatorShutdown(
      { worktree: WORKTREE_ID, managedOnly: true },
      { callerWindowKey: 'main' }
    )
    expect(ignored).toEqual({ ok: true })
    expect(h.shutdownActiveManagedForWorktree).not.toHaveBeenCalled()

    const allowed = await h.commands.emulatorShutdown(
      { worktree: WORKTREE_ID, managedOnly: true },
      { callerWindowKey: 'win-popout' }
    )
    expect(allowed).toEqual({ ok: true, deviceUdid: SESSION_INFO.deviceUdid })
    expect(h.shutdownActiveManagedForWorktree).toHaveBeenCalledTimes(1)
    expect(h.shutdownActiveManagedForWorktree).toHaveBeenCalledWith(WORKTREE_ID)
  })

  it('still allows explicit user shutdowns and CLI shutdowns without callerWindowKey', async () => {
    const h = createHarness({ ownerWindowKey: 'win-popout' })

    await h.commands.emulatorShutdown({ worktree: WORKTREE_ID, managedOnly: true })
    expect(h.shutdownActiveManagedForWorktree).toHaveBeenCalledTimes(1)

    await h.commands.emulatorShutdown(
      { worktree: WORKTREE_ID, managedOnly: false },
      { callerWindowKey: 'main' }
    )
    expect(h.shutdown).toHaveBeenCalledTimes(1)
  })

  it('routes emulator auto-attach and pane-focus to the workspace owner window instead of main', async () => {
    const mainFallbackSends: { windowId: number; channel: string; payload: unknown }[] = []
    setRuntimeDesktopSurface({
      showNotification: () => false,
      hasWindow: () => true,
      hasLiveRenderer: () => true,
      sendToWindow: (windowId, channel, payload) => {
        mainFallbackSends.push({ windowId, channel, payload })
        return true
      },
      requestRenderer: () => Promise.reject(new Error('unused'))
    })

    const ownerAutoAttach = vi.fn(() => true)
    const ownerPaneFocus = vi.fn(() => true)
    const h = createHarness({
      ownerWindowKey: 'win-popout',
      notifyEmulatorAutoAttach: ownerAutoAttach,
      notifyEmulatorPaneFocus: ownerPaneFocus
    })

    const result = await h.commands.emulatorAttach({ worktree: WORKTREE_ID, focus: true })
    expect(result).toEqual({ attached: true, info: SESSION_INFO })
    expect(ownerAutoAttach).toHaveBeenCalledWith(WORKTREE_ID, SESSION_INFO)
    expect(ownerPaneFocus).toHaveBeenCalledWith(WORKTREE_ID)
    expect(mainFallbackSends).toEqual([])
  })
})
