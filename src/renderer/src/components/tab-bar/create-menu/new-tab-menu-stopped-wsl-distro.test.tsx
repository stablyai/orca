// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  wslDistroStoppedMessage,
  wslDistroUnverifiableMessage
} from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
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
  return new Proxy(
    {
      preflight: new Proxy({ detectAgents }, inert),
      runtime: new Proxy({ subscribe: async () => ({ unsubscribe: () => {} }) }, inert)
    },
    inert
  )
}

// While the distro stays stopped, every probe main receives is refused.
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

const isWake = ([args]: [{ wakeWslDistro?: boolean }?]): boolean => args?.wakeWslDistro === true

// The tab bar's "+" menu, opened for `worktreeId`.
function openNewTabMenu(worktreeId: string) {
  return renderHook(() =>
    useTabBarCreateMenuController({
      worktreeId,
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
}

async function refuseBackgroundProbe(worktreeId: string, message: string): Promise<void> {
  detectAgents.mockRejectedValueOnce(new Error(message))
  await act(() => useAppStore.getState().ensureDetectedAgents(worktreeId))
  detectAgents.mockClear()
}

it('opening the new-tab menu never asks to start a stopped WSL distro, and says it is stopped', async () => {
  await refuseBackgroundProbe('wt-1', wslDistroStoppedMessage('Ubuntu'))
  expect(useAppStore.getState().readLocalAgentInventoryRefusal('wt-1')).toBe('stopped')

  const { result } = openNewTabMenu('wt-1')

  await waitFor(() => expect(detectAgents).toHaveBeenCalled())
  // The open re-asks in the background only; a wake would start the distro.
  expect(detectAgents.mock.calls.some(isWake)).toBe(false)
  await waitFor(() =>
    expect(result.current.agentMenu).toMatchObject({
      state: 'settled',
      detection: { detectedIds: null, hostUnavailableReason: expect.stringMatching(/stopped/) }
    })
  )
})

// Another workspace started the distro: the re-ask on the next open lists the agents.
it('lists the agents on the next open once the distro runs', async () => {
  await refuseBackgroundProbe('wt-1', wslDistroStoppedMessage('Ubuntu'))
  detectAgents.mockResolvedValueOnce(['claude'])

  const { result } = openNewTabMenu('wt-1')

  await waitFor(() =>
    expect(result.current.agentMenu).toMatchObject({
      state: 'settled',
      detection: { detectedIds: ['claude'], hostUnavailableReason: null }
    })
  )
  expect(detectAgents.mock.calls.some(isWake)).toBe(false)
})

it('does not call a distro stopped when WSL did not answer', async () => {
  await refuseBackgroundProbe('wt-1', wslDistroUnverifiableMessage('Ubuntu'))
  detectAgents.mockRejectedValueOnce(new Error(wslDistroUnverifiableMessage('Ubuntu')))

  const { result } = openNewTabMenu('wt-1')

  await waitFor(() => expect(result.current.agentMenu.state).toBe('settled'))
  const model = result.current.agentMenu
  expect(
    model.state === 'settled' ? (model.detection.hostUnavailableReason ?? '') : ''
  ).not.toMatch(/stopped/)
})
