// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'

const inventoryOpenCalls = vi.hoisted(() => [] as boolean[])

vi.mock('../../agent/use-agent-launch-picker-inventory', () => ({
  useAgentLaunchPickerInventorySource: (_worktreeId: string, _model: unknown, open: boolean) => {
    inventoryOpenCalls.push(open)
    return { getSnapshot: () => [], subscribe: () => () => {} }
  }
}))

vi.mock('../../agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useNewTabAgentMenuRows: () => ({ state: 'loading', placeholderCount: 0 })
}))

vi.mock('@/lib/agent-session/launch/inventory/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: (worktreeId: string) => ({ kind: 'local', worktreeId })
}))

const controllerProps: Omit<
  Parameters<typeof useTabBarCreateMenuController>[0],
  'newTabMenuOpen' | 'pickerInventoryNeeded'
> = {
  worktreeId: 'wt-1',
  resolvedGroupId: 'group-1',
  terminalOnly: false,
  mobileEmulatorEnabled: false,
  managedBrowserCreationEnabled: false,
  mobileEmulatorCreationEnabled: false,
  workspaceHasSimulatorTab: false,
  showWindowsShellMenu: false,
  projectRuntimeShellMenuMode: null,
  defaultWindowsShell: 'bash',
  defaultWindowsPowerShellImplementation: 'auto',
  windowsTerminalCapabilities: {
    wslAvailable: false,
    wslDistros: [],
    pwshAvailable: false,
    gitBashAvailable: false,
    hostPlatform: 'linux',
    isLoading: false
  },
  onNewTerminalTab: () => {},
  onNewBrowserTab: () => {},
  queueNewActiveTerminalFocusAfterNewTabMenuClose: () => {},
  queueTerminalTabFocusAfterNewTabMenuClose: () => {},
  queueFocusAfterNewTabMenuClose: () => {}
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  inventoryOpenCalls.length = 0
})

afterEach(cleanup)

it('keeps the picker inventory closed when its consumer does not need it', () => {
  const { rerender } = renderHook(
    ({ pickerInventoryNeeded }: { pickerInventoryNeeded?: boolean }) =>
      useTabBarCreateMenuController({
        ...controllerProps,
        newTabMenuOpen: true,
        pickerInventoryNeeded
      }),
    { initialProps: {} }
  )
  expect(inventoryOpenCalls.length).toBeGreaterThan(0)
  expect(inventoryOpenCalls.every(Boolean)).toBe(true)

  inventoryOpenCalls.length = 0
  rerender({ pickerInventoryNeeded: false })
  expect(inventoryOpenCalls.length).toBeGreaterThan(0)
  expect(inventoryOpenCalls.every((open) => !open)).toBe(true)
})
