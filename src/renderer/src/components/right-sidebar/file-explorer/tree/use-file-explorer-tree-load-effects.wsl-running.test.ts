// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useFileExplorerTreeLoadEffects } from './use-file-explorer-tree-load-effects'
import { createFileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import { noteFileExplorerRootListed, trackFileExplorerWakeRead } from './file-explorer-wake-reads'
import { wslDistroStoppedMessage } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const STOPPED = wslDistroStoppedMessage('orca-qa-f4')
const ROOT = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\proj'
// Retry's listing below marks ROOT fresh for module lifetime; scoping tests use their own root.
const OTHER_ROOT = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\other'
const listeners = new Set<(distro: string) => void>()
const readyListeners = new Set<(incarnation: string) => void>()
const onRunning = (distro: string): void => listeners.forEach((listener) => listener(distro))
const onBackendReady = (incarnation = 'inc-2'): void =>
  readyListeners.forEach((listener) => listener(incarnation))

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    },
    agentStatus: {
      onBackendReady: (listener: (incarnation: string) => void) => {
        readyListeners.add(listener)
        return () => readyListeners.delete(listener)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  listeners.clear()
  readyListeners.clear()
})

function mount(rootError: string | null, root = ROOT) {
  const resetAndLoad = vi.fn()
  renderHook(() =>
    useFileExplorerTreeLoadEffects({
      workspaceKey: 'folder:f4',
      visibleFilesWorktreePath: root,
      expanded: new Set(),
      savedExpanded: new Set(),
      dirCache: {},
      loadingDirPaths: new Set(),
      rootError,
      isDirStale: () => false,
      loadDir: vi.fn(() => Promise.resolve(true)),
      refreshReopenedDirs: vi.fn(() => Promise.resolve()),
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
  const resetAndLoad = mount(STOPPED)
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
  const resetAndLoad = mount(STOPPED)
  noteFileExplorerRootListed(ROOT)
  onRunning('orca-qa-f4')
  expect(resetAndLoad).not.toHaveBeenCalled()
})

it("leaves another distro's refused root alone when a different distro starts", () => {
  const resetAndLoad = mount(STOPPED, OTHER_ROOT)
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

it('asks again after a backend restart even right after a good listing or while a wake read is open', () => {
  const resetAndLoad = mount(STOPPED)
  noteFileExplorerRootListed(ROOT)
  const tracker = createFileExplorerDirLoadTracker()
  const settle = trackFileExplorerWakeRead(tracker, ROOT, tracker.begin(ROOT))
  try {
    onBackendReady('inc-after-good-listing')
    expect(resetAndLoad).toHaveBeenCalledTimes(1)
  } finally {
    settle('superseded')
  }
})

it('leaves listed or non-WSL-refused roots alone after a backend restart', () => {
  const listed = mount(null, OTHER_ROOT)
  const local = mount('EACCES: permission denied', 'C:\\Users\\qa\\proj')
  onBackendReady('inc-non-refused')
  expect(listed).not.toHaveBeenCalled()
  expect(local).not.toHaveBeenCalled()
})
