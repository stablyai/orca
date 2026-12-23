import { describe, expect, it, vi } from 'vitest'
import type * as AppWindowRegistry from './app-window-registry'

const titles = vi.hoisted(() => new Map<string, string>())
const destroyed = vi.hoisted(() => new Set<string>())
vi.mock('./app-window-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof AppWindowRegistry>()),
  appWindowByKey: (windowKey: string) =>
    titles.has(windowKey)
      ? {
          window: {
            isDestroyed: () => destroyed.has(windowKey),
            webContents: { isDestroyed: () => false, getTitle: () => titles.get(windowKey) }
          }
        }
      : null
}))

import { formatFullWindowBaseTitle } from './window-title-status'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'

describe('formatFullWindowBaseTitle', () => {
  it('keeps the plain app name while the renderer title is idle', () => {
    titles.set(MAIN_WINDOW_KEY, 'Orca')
    expect(formatFullWindowBaseTitle(MAIN_WINDOW_KEY, '')).toBe('Orca')
  })

  it('uses the opt-in workspace title the renderer rendered', () => {
    titles.set(MAIN_WINDOW_KEY, 'Orca — orca / fix-login [ENG-42]')
    expect(formatFullWindowBaseTitle(MAIN_WINDOW_KEY, '')).toBe('Orca — orca / fix-login [ENG-42]')
  })

  it('falls back to the owned title for secondary windows with an idle renderer', () => {
    titles.set('w2', 'Orca')
    expect(formatFullWindowBaseTitle('w2', 'fix-login')).toBe('fix-login — Orca')
  })

  it('does not read the renderer title of a destroyed window', () => {
    titles.set('w3', 'Orca — orca / fix-login')
    destroyed.add('w3')
    expect(formatFullWindowBaseTitle('w3', 'fix-login')).toBe('fix-login — Orca')
  })
})
