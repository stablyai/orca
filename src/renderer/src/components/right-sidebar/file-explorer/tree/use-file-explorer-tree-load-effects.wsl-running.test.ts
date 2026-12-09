// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useFileExplorerTreeLoadEffects } from './use-file-explorer-tree-load-effects'
import { noteFileExplorerRootListed } from './file-explorer-wake-reads'

const ROOT = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\proj'
let onRunning: ((distro: string) => void) | null = null

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
        onRunning = listener
        return () => {
          onRunning = null
        }
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  onRunning = null
})

function mount(rootError: string | null) {
  const resetAndLoad = vi.fn()
  renderHook(() =>
    useFileExplorerTreeLoadEffects({
      workspaceKey: 'folder:f4',
      visibleFilesWorktreePath: ROOT,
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
  onRunning?.('orca-qa-f4')
  expect(resetAndLoad).toHaveBeenCalledTimes(1)
})

it('leaves a listed root alone when a distro starts', () => {
  const resetAndLoad = mount(null)
  onRunning?.('orca-qa-f4')
  expect(resetAndLoad).not.toHaveBeenCalled()
})

it("keeps a root Retry just listed: the distro's running signal right after does not relist it", () => {
  // Retry's read listed; the effect still holds the older render's error when the signal lands.
  const resetAndLoad = mount("WSL distro 'orca-qa-f4' is not running.")
  noteFileExplorerRootListed(ROOT)
  onRunning?.('orca-qa-f4')
  expect(resetAndLoad).not.toHaveBeenCalled()
})
