import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../app-window-registry'
import { focusRegisteredDesktopWindow } from './secondary-window-crash-recovery'

vi.mock('electron', () => ({ app: {}, BaseWindow: class {}, BrowserWindow: class {} }))

const calls: string[] = []

function openWindow(state: 'visible' | 'hidden' | 'minimized'): void {
  const call = (name: string) => () => void calls.push(name)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members presentation and the registry read.
  const window = {
    id: 1,
    isDestroyed: () => false,
    isMinimized: () => state === 'minimized',
    isVisible: () => state === 'visible',
    show: call('show'),
    showInactive: call('showInactive'),
    focus: call('focus'),
    restore: call('restore'),
    on: () => {},
    once: () => {},
    webContents: {
      id: 1,
      on: () => {},
      once: () => {},
      isCrashed: () => false,
      isDestroyed: () => false
    }
  } as unknown as BrowserWindow
  registerAppWindow(window, { kind: 'workspace', restore: 'none', windowKey: 'win' })
}

beforeEach(() => {
  calls.length = 0
  for (const name of ['BACKGROUND_LAUNCH', 'ORCAD_SIDECAR', 'E2E_HEADLESS', 'E2E_HEADFUL']) {
    vi.stubEnv(`ORCA_${name}`, undefined)
  }
})
afterEach(() => {
  resetAppWindowRegistryForTests()
  vi.unstubAllEnvs()
})

it.each([
  { state: 'visible', mode: 'show-inactive', done: [] },
  { state: 'minimized', mode: 'show-inactive', done: [] },
  { state: 'hidden', mode: 'show-inactive', done: ['showInactive'] },
  { state: 'visible', mode: 'focus', done: ['show', 'focus'] },
  { state: 'minimized', mode: 'focus', done: ['restore', 'show', 'focus'] }
] as const)('a $state window asked to $mode in a normal launch', ({ state, mode, done }) => {
  openWindow(state)
  expect(focusRegisteredDesktopWindow('win', mode, () => {})).toBe(true)
  expect(calls).toEqual(done)
})
