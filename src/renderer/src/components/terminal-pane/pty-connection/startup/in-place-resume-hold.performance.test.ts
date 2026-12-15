import { expect, it } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { runPaneResumeAttempt } from './in-place-resume-hold'

it('starts a resume with the fitted grid without reading layout again', async () => {
  let layoutReads = 0
  const session = {
    cacheKey: 'tab:1',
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
  } as unknown as ConnectPanePtySession

  const spawn = Promise.resolve('pty')
  const attempt = runPaneResumeAttempt(session, () => spawn)
  expect(attempt).toBe(spawn)
  await attempt
  expect(layoutReads).toBe(0)
})
