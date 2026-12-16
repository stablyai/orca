// PR #69923 deferred terminal starts behind WebGL and repeated the initial pane fit.
import { expect, it, vi } from 'vitest'
import {
  getTerminalWebglAddonConstructor,
  primeTerminalWebglAddon
} from '@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'
import { runPaneResumeAttempt } from './in-place-resume-hold'

vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }))
vi.mock('@/lib/pane-manager/terminal-rendering/pane-webgl-renderer', () => ({
  isPaneAwaitingWebglAddon: () => true
}))

it('starts a resume during WebGL loading without reading layout again', async () => {
  const loading = primeTerminalWebglAddon()
  let layoutReads = 0
  const session = {
    cacheKey: 'tab:1',
    disposed: false,
    waitTeardowns: [],
    deps: {},
    pane: {
      terminal: { cols: 100, rows: 30 },
      container: {
        getBoundingClientRect() {
          layoutReads++
          return { width: 800, height: 600 }
        }
      }
    }
  }

  let starts = 0
  const attempt = runPaneResumeAttempt(session, () => {
    starts++
    return Promise.resolve('pty')
  })
  expect(starts).toBe(1)
  expect(getTerminalWebglAddonConstructor()).toBeNull()
  await Promise.all([attempt, loading])
  expect(layoutReads).toBe(0)
})
