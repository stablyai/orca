/**
 * The window's slept-pane bindings for an automatic move: only the window knows them, and a
 * move without them misses those panes' history. Main asks; the window answers by request id.
 */
import { randomUUID } from 'node:crypto'
import type { WslMoveInitiator } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveRequest } from '#shared/wsl-move/wsl-move-driver-types'
import { WSL_MOVE_ORCHESTRATOR_SLEPT_PANES_REQUEST_CHANNEL } from '#shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveWindowCase } from '#shared/wsl-move/wsl-move-window-case'
import { WslMoveWindowUnavailableError } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-window-unavailable-error'
import type { WslMoveWindows } from './wsl-move-windows'

// Asked twice: a busy page can miss the first time limit, and a reload loses the question.
const SLEPT_PANES_TIMEOUTS_MS: Record<WslMoveInitiator, readonly number[]> = {
  user: [5_000, 5_000],
  // Nothing is paused yet and nobody waits, so a page busy for longer still gets to answer.
  auto: [5_000, 25_000]
}
// A page still loading (a move's reload) has no answerer yet; wait for it, bounded.
const SLEPT_PANES_ANSWERER_WAIT_MS = 60_000

type AnswererContents = {
  on: ((
    event: 'did-start-navigation',
    listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void
  ) => unknown) &
    ((event: 'render-process-gone', listener: () => void) => unknown)
}
let answerer: AnswererContents | null = null
const watched = new WeakSet<AnswererContents>()
const answererWaiters = new Set<() => void>()

/** The window's page subscribed to the request: it answers until its next page load or its crash. */
export function noteWslMoveSleptPanesAnswerer(contents: AnswererContents): void {
  if (!watched.has(contents)) {
    watched.add(contents)
    // Only the main frame's new document drops the answerer; subframes and in-page moves don't.
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && answerer === contents) {
        answerer = null
      }
    })
    contents.on('render-process-gone', () => {
      if (answerer === contents) {
        answerer = null
      }
    })
  }
  answerer = contents
  for (const wake of answererWaiters) {
    wake()
  }
}

/** True once `contents`' current page can answer; false when it did not within the wait. */
function waitForWslMoveSleptPanesAnswerer(
  contents: unknown,
  waitMs = SLEPT_PANES_ANSWERER_WAIT_MS
): Promise<boolean> {
  if (answerer === contents) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const done = (ready: boolean) => {
      clearTimeout(timer)
      answererWaiters.delete(check)
      resolve(ready)
    }
    const check = () => {
      if (answerer === contents) {
        done(true)
      }
    }
    const timer = setTimeout(() => done(false), waitMs)
    answererWaiters.add(check)
  })
}

type SleptPanes = NonNullable<WslMoveRequest['sleptPanes']>

type SleptPanesAnswer = SleptPanes | Extract<WslMoveWindowCase, 'no_answer' | 'page_error'>

const sleptPaneRequests = new Map<string, (answer: SleptPanesAnswer) => void>()

/** The window's slept-pane bindings, which only it knows; a move without them misses their history. */
export async function requestSleptPanes(
  windows: WslMoveWindows,
  initiator: WslMoveInitiator
): Promise<SleptPanes> {
  for (const timeoutMs of SLEPT_PANES_TIMEOUTS_MS[initiator]) {
    const answer = await askForSleptPanes(windows, timeoutMs)
    if (answer === 'page_error') {
      throw new WslMoveWindowUnavailableError(answer)
    }
    if (answer !== 'no_answer') {
      return answer
    }
  }
  throw new WslMoveWindowUnavailableError('no_answer')
}

async function askForSleptPanes(
  windows: WslMoveWindows,
  timeoutMs: number
): Promise<SleptPanesAnswer> {
  const window = windows.mainWindow()
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
    throw new WslMoveWindowUnavailableError('no_window')
  }
  // A reload (the release before a re-take) leaves no answerer until the new page subscribes.
  const isReady = await waitForWslMoveSleptPanesAnswerer(window.webContents)
  if (window.isDestroyed()) {
    throw new WslMoveWindowUnavailableError('no_window')
  }
  if (!isReady) {
    throw new WslMoveWindowUnavailableError(
      window.webContents.isCrashed() ? 'page_crashed' : 'page_not_ready'
    )
  }
  const requestId = randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => answer('no_answer'), timeoutMs)
    function answer(result: SleptPanesAnswer): void {
      clearTimeout(timer)
      sleptPaneRequests.delete(requestId)
      resolve(result)
    }
    sleptPaneRequests.set(requestId, answer)
    window.webContents.send(WSL_MOVE_ORCHESTRATOR_SLEPT_PANES_REQUEST_CHANNEL, { requestId })
  })
}

function parseSleptPanes(value: unknown): SleptPanes | null {
  if (!Array.isArray(value)) {
    return null
  }
  const panes: SleptPanes = []
  for (const entry of value) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('paneKey' in entry) ||
      !('sessionId' in entry) ||
      typeof entry.paneKey !== 'string' ||
      typeof entry.sessionId !== 'string'
    ) {
      return null
    }
    panes.push({ paneKey: entry.paneKey, sessionId: entry.sessionId })
  }
  return panes
}

/** The window's answer; null or an unparseable one fails the request rather than move without panes. */
export function answerWslMoveSleptPanes(requestId: string, value: unknown): void {
  sleptPaneRequests.get(requestId)?.(parseSleptPanes(value) ?? 'page_error')
}
