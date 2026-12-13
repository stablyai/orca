// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { WindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { useSettingsTerminalModel } from './use-settings-terminal-model'

type TerminalModelInput = Parameters<typeof useSettingsTerminalModel>[0]

const caps = (
  hostPlatform: NodeJS.Platform | null,
  shells: { pwshAvailable: boolean; gitBashAvailable: boolean }
): WindowsTerminalCapabilities => ({
  hostPlatform,
  wslAvailable: false,
  wslDistros: [],
  isLoading: false,
  ...shells
})

const noShells = caps(null, { pwshAvailable: false, gitBashAvailable: false })
const hosts = vi.hoisted(() => {
  const state: { scoped?: WindowsTerminalCapabilities; desktop?: WindowsTerminalCapabilities } = {}
  return state
})

vi.mock('@/runtime/hosts/capabilities/windows-terminal-capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWindowsTerminalCapabilities: () => hosts.scoped ?? noShells,
  // The desktop only reports pwsh / Git Bash when Settings asks it to load them.
  useLocalWindowsTerminalCapabilities: (enabled: boolean) =>
    (enabled ? hosts.desktop : undefined) ?? noShells
}))
vi.mock('@/runtime/hosts/capabilities/useWindowsTerminalCapabilityOwnerKey', () => ({
  useWindowsTerminalCapabilityOwnerKey: () => 'runtime:remote-1'
}))

beforeEach(() => {
  hosts.scoped = undefined
  hosts.desktop = undefined
})

function renderTerminalScope(isWindows: boolean, available = true) {
  const model: TerminalModelInput = {
    settingsHostScope: {
      target: { kind: 'environment', environmentId: 'remote-1' },
      available
    },
    isWindows,
    isWebClient: false,
    settingsProjectList: [],
    settingsProjectHostSelection: {},
    settingsProjectSetupSelection: {},
    repos: [],
    mountedSectionIds: new Set(['terminal']),
    setMountedSectionIds: () => {}
  }
  const navigation = { neededSectionIds: new Set(['terminal']) }
  return renderHook(() => useSettingsTerminalModel(model, navigation)).result.current
}

it('describes the Windows desktop shells while scoped to a remote Linux host', () => {
  hosts.scoped = caps('linux', { pwshAvailable: false, gitBashAvailable: false })
  hosts.desktop = caps('win32', { pwshAvailable: true, gitBashAvailable: true })

  const terminal = renderTerminalScope(true)

  expect(terminal.localWslSupportedPlatform).toBe(true)
  expect(terminal.runtimeWslSupportedPlatform).toBe(false)
  expect(terminal.terminalWindowsShellCapabilities).toBe(hosts.desktop)
})

it('still describes the Windows desktop shells when the remote host is unavailable', () => {
  hosts.desktop = caps('win32', { pwshAvailable: true, gitBashAvailable: true })

  const terminal = renderTerminalScope(true, false)

  expect(terminal.localWslSupportedPlatform).toBe(true)
  expect(terminal.terminalWindowsShellCapabilities).toBe(hosts.desktop)
})

it('describes the scoped Windows host shells from a macOS desktop', () => {
  hosts.scoped = caps('win32', { pwshAvailable: true, gitBashAvailable: false })
  hosts.desktop = caps('darwin', { pwshAvailable: false, gitBashAvailable: false })

  const terminal = renderTerminalScope(false)

  expect(terminal.localWslSupportedPlatform).toBe(false)
  expect(terminal.runtimeWslSupportedPlatform).toBe(true)
  expect(terminal.terminalWindowsShellCapabilities).toBe(hosts.scoped)
})
