// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useFileExplorerTreeLoadEffects } from './use-file-explorer-tree-load-effects'
import { noteFileExplorerRootListed } from './file-explorer-wake-reads'

const ROOT = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\proj'
// Retry's listing below marks ROOT fresh for module lifetime; scoping tests use their own root.
const OTHER_ROOT = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\other'
// Unknown payloads: an older main may send none.
const listeners = new Set<(distro: unknown) => void>()
const onRunning = (distro: unknown): void => listeners.forEach((listener) => listener(distro))

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: unknown) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  listeners.clear()
})

function mount(rootError: string | null, root = ROOT) {
  const resetAndLoad = vi.fn()
  renderHook(() =>
    useFileExplorerTreeLoadEffects({
      workspaceKey: 'folder:f4',
      visibleFilesWorktreePath: root,
      expanded: new Set(),
      dirCache: {},
      loadingDirPaths: new Set(),
      rootError,
      isDirStale: () => false,
      loadDir: vi.fn(() => Promise.resolve(true)),
      refreshTree: vi.fn(() => Promise.resolve()),
      resetAndLoad,
      resetSelection: vi.fn(),
      clearNameFilter: vi.fn()
    })
  )
  resetAndLoad.mockClear()
  return resetAndLoad
}

it('relists a root a stopped distro refused once that distro runs, however it started', () => {
  const resetAndLoad = mount("WSL distro 'orca-qa-f4' is not running.")
  onRunning('orca-qa-f4')
  expect(resetAndLoad).toHaveBeenCalledTimes(1)
})

it('leaves a listed root alone when a distro starts', () => {
  const resetAndLoad = mount(null)
  onRunning('orca-qa-f4')
  expect(resetAndLoad).not.toHaveBeenCalled()
})

it("keeps a root Retry just listed: the distro's running signal right after does not relist it", () => {
  // Retry's read listed; the effect still holds the older render's error when the signal lands.
  const resetAndLoad = mount("WSL distro 'orca-qa-f4' is not running.")
  noteFileExplorerRootListed(ROOT)
  onRunning('orca-qa-f4')
  expect(resetAndLoad).not.toHaveBeenCalled()
})

it("leaves another distro's refused root alone when a different distro starts", () => {
  const resetAndLoad = mount("WSL distro 'orca-qa-f4' is not running.", OTHER_ROOT)
  onRunning('Ubuntu')
  expect(resetAndLoad).not.toHaveBeenCalled()
  onRunning('ORCA-QA-F4')
  expect(resetAndLoad).toHaveBeenCalledTimes(1)
})

it('leaves a local or SSH root error alone when a WSL distro starts', () => {
  const local = mount('EACCES: permission denied', 'C:\\Users\\qa\\proj')
  const ssh = mount('Connection lost', '/home/qa/proj')
  onRunning('orca-qa-f4')
  expect(local).not.toHaveBeenCalled()
  expect(ssh).not.toHaveBeenCalled()
})

it('relists only a WSL root when the signal names no distro (an older main)', () => {
  const wsl = mount("WSL distro 'orca-qa-f4' is not running.", OTHER_ROOT)
  const local = mount('EACCES: permission denied', 'C:\\Users\\qa\\proj')
  onRunning(undefined)
  expect(wsl).toHaveBeenCalledTimes(1)
  expect(local).not.toHaveBeenCalled()
})
