import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wslMoveCutoverFixture } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { listWslMoveCutovers } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  scheduleWslMoveRewriteRetry,
  WSL_MOVE_REWRITE_RETRY_DELAYS_MS
} from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-rewrite-retry'
import { registerWslMoveBrowserCookieStore } from '../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-store'
import { runWslMoveDesktopRewritePass } from '../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite'
import { resetWslMoveDesktopRewriteStoresForTests } from '../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite-stores'
import { WSL_MOVE_BROWSER_COOKIES_STORE_ID } from '../../shared/wsl-move/wsl-move-browser-cookie-copy'
import { backendWslMoveBrowserCookies } from './backend-wsl-startup'

// The backend core has no browser sessions: a committed move's cookie copy must wait, not fail the
// pass or spin, and the rewrite retry comes back for it on its backoff.
let userDataPath = ''
let pausedPasses = 0

beforeEach(() => {
  vi.useFakeTimers()
  userDataPath = mkdtempSync(join(tmpdir(), 'backend-wsl-move-cookies-'))
  pausedPasses = 0
  vi.spyOn(console, 'warn').mockImplementation((message: unknown) => {
    if (String(message).includes('wsl_move_browser_sessions_not_ready')) {
      pausedPasses += 1
    }
  })
  seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('move-1', 'destination-committed'))
  registerWslMoveBrowserCookieStore(backendWslMoveBrowserCookies(userDataPath))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  resetWslMoveDesktopRewriteStoresForTests()
  rmSync(userDataPath, { recursive: true, force: true })
})

const cookiesPending = (): boolean =>
  listWslMoveCutovers(userDataPath).some(
    (cutover) => !cutover.rewrittenStores.includes(WSL_MOVE_BROWSER_COOKIES_STORE_ID)
  )

it("keeps a committed move's cookie copy pending, retrying it once per backoff step", async () => {
  await expect(runWslMoveDesktopRewritePass({ userDataPath })).resolves.toBeUndefined()
  expect(pausedPasses).toBe(1)
  expect(cookiesPending()).toBe(true)

  scheduleWslMoveRewriteRetry(userDataPath)
  for (const [step, delay] of [...WSL_MOVE_REWRITE_RETRY_DELAYS_MS, 10 * 60_000].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(pausedPasses).toBe(step + 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(pausedPasses).toBe(step + 2)
  }
  expect(cookiesPending()).toBe(true)
})
