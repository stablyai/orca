// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveProjectExecutionRuntime } from '../../../../../shared/execution-host/project-execution-runtime'
import { terminalSpawnRepairRefusal } from '../../../../../shared/execution-host/project-runtime-terminal-refusal'
import { loadWindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { useTerminalPaneErrorCallbacks } from './use-terminal-pane-error-callbacks'
import type { TerminalPaneFoundation } from '../controller/use-terminal-pane-foundation'

let installed = ['Debian']
const listDistros = vi.fn(() => Promise.resolve(installed))

vi.stubGlobal('api', {
  wsl: { isAvailable: () => Promise.resolve(true), listDistros },
  pwsh: { isAvailable: () => Promise.resolve(false) },
  gitBash: { isAvailable: () => Promise.resolve(false) },
  runtime: { getStatus: () => Promise.resolve({ hostPlatform: 'win32' }) }
})

afterEach(() => {
  vi.useRealTimers()
})

// What a new terminal in an Ubuntu project resolves to from the window's cached distro list.
function nextTerminal() {
  return resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: 'p1',
    projectRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' },
    ...getCachedLocalProjectRuntimeWslContext()
  })
}

const REFUSAL = `Error invoking remote method 'pty:spawn': Error: ${terminalSpawnRepairRefusal({
  projectId: 'p1',
  preferredRuntime: { kind: 'wsl', distro: 'Ubuntu' },
  reason: 'wsl-distro-missing',
  source: 'project-override',
  cacheKey: 'p1:repair:wsl-distro-missing:Ubuntu'
})}`

it('lets the next terminal start once a refused distro is re-imported, re-reading at most once a minute', async () => {
  await loadWindowsTerminalCapabilities()
  expect(nextTerminal().status).toBe('repair-required')

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the error path reads only these setters and refs.
  const foundation = {
    managerRef: { current: null },
    paneTransportsRef: { current: new Map() },
    setSessionStateSaveFailureMessage: vi.fn(),
    setTerminalError: vi.fn(),
    setTerminalErrorsByPaneId: vi.fn(),
    sshReconnectOwnsTerminalErrorsRef: { current: false }
  } as unknown as TerminalPaneFoundation
  const { result } = renderHook(() => useTerminalPaneErrorCallbacks(foundation))

  installed = ['Ubuntu', 'Debian']
  listDistros.mockClear()
  result.current.onPtyErrorRef.current(1, REFUSAL)
  await vi.waitFor(() => expect(nextTerminal().status).toBe('resolved'))
  expect(listDistros).toHaveBeenCalledTimes(1)

  // Another refusal inside the minute doesn't re-read.
  result.current.onPtyErrorRef.current(1, REFUSAL)
  await Promise.resolve()
  expect(listDistros).toHaveBeenCalledTimes(1)
})
