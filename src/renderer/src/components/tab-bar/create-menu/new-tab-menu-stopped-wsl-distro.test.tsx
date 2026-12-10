// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { WindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'

// A legacy \\wsl.localhost project: its agents live in the guest, listed by this computer.
vi.mock('@/lib/agent-session/launch/inventory/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: (worktreeId: string) => ({ kind: 'local', worktreeId })
}))

const windowsTerminalCapabilities: WindowsTerminalCapabilities = {
  wslAvailable: true,
  wslDistros: ['Ubuntu'],
  pwshAvailable: false,
  gitBashAvailable: false,
  hostPlatform: 'win32',
  isLoading: false
}

// Every other preload call the menu makes answers an empty list.
function preloadApi(detectAgents: (args?: { wakeWslDistro?: boolean }) => Promise<string[]>) {
  const inert: ProxyHandler<object> = {
    get: (target, key) =>
      key === 'then' ? undefined : (Reflect.get(target, key) ?? new Proxy(async () => [], inert))
  }
  return new Proxy({ preflight: new Proxy({ detectAgents }, inert) }, inert)
}

const detectAgents = vi.fn(async (_args?: { wakeWslDistro?: boolean }): Promise<string[]> => {
  throw new Error(wslDistroStoppedMessage('Ubuntu'))
})

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  detectAgents.mockClear()
  vi.stubGlobal('api', preloadApi(detectAgents))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('opening the new-tab menu never asks to start a stopped WSL distro, and says it is stopped', async () => {
  // The workspace's background probe was refused because its distro is stopped.
  await act(() => useAppStore.getState().ensureDetectedAgents('wt-1'))
  expect(useAppStore.getState().isLocalAgentInventoryRefused('wt-1')).toBe(true)
  detectAgents.mockClear()

  // The tab bar's "+" menu, opened.
  const { result } = renderHook(() =>
    useTabBarCreateMenuController({
      worktreeId: 'wt-1',
      resolvedGroupId: 'group-1',
      newTabMenuOpen: true,
      terminalOnly: false,
      mobileEmulatorEnabled: false,
      managedBrowserCreationEnabled: false,
      mobileEmulatorCreationEnabled: false,
      workspaceHasSimulatorTab: false,
      showWindowsShellMenu: false,
      projectRuntimeShellMenuMode: null,
      defaultWindowsShell: 'wsl.exe',
      defaultWindowsPowerShellImplementation: 'auto',
      windowsTerminalCapabilities,
      onNewTerminalTab: () => {},
      onNewBrowserTab: () => {},
      queueNewActiveTerminalFocusAfterNewTabMenuClose: () => {},
      queueTerminalTabFocusAfterNewTabMenuClose: () => {},
      queueFocusAfterNewTabMenuClose: () => {}
    })
  )

  await waitFor(() => expect(result.current.agentMenu.state).toBe('settled'))
  // A probe that would start the distro is sent as a wake; none may be.
  expect(detectAgents.mock.calls.some(([args]) => args?.wakeWslDistro === true)).toBe(false)
  const model = result.current.agentMenu
  if (model.state !== 'settled') {
    throw new Error('menu did not settle')
  }
  expect(model.detection.detectedIds).toBeNull()
  expect(model.detection.hostUnavailableReason).toMatch(/stopped/)
})
