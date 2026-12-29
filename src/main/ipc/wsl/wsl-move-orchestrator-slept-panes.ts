/**
 * The window's slept-pane bindings for an automatic move: only the window knows them, and a
 * move without them misses those panes' history. Main asks; the window answers by request id.
 */
import { randomUUID } from 'node:crypto'
import type { WslMoveRequest } from '#shared/wsl-move/wsl-move-driver-types'
import { WSL_MOVE_ORCHESTRATOR_SLEPT_PANES_REQUEST_CHANNEL } from '#shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveWindows } from './wsl-move-windows'

const SLEPT_PANES_TIMEOUT_MS = 5_000
// A page still loading (a move's reload) has no answerer yet; wait for it, bounded.
export const SLEPT_PANES_ANSWERER_WAIT_MS = 60_000

type AnswererContents = {
  on: (
    event: 'did-start-navigation',
    listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void
  ) => unknown
}
let answerer: AnswererContents | null = null
const watched = new WeakSet<AnswererContents>()
const answererWaiters = new Set<() => void>()

/** The window's page subscribed to the request: it answers until its next page load starts. */
export function noteWslMoveSleptPanesAnswerer(contents: AnswererContents): void {
  if (!watched.has(contents)) {
    watched.add(contents)
    // Only the main frame's new document drops the answerer; subframes and in-page moves don't.
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && answerer === contents) {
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
export function waitForWslMoveSleptPanesAnswerer(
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

const sleptPaneRequests = new Map<string, (panes: SleptPanes | null) => void>()

/** The window's slept-pane bindings, which only it knows; a move without them misses their history. */
export async function requestSleptPanes(windows: WslMoveWindows): Promise<SleptPanes> {
  // Asked twice: a busy page can miss the first time limit, and a reload loses the question.
  const panes = (await askForSleptPanes(windows)) ?? (await askForSleptPanes(windows))
  if (!panes) {
    throw new Error('wsl_move_window_unavailable')
  }
  return panes
}

/** Null when the window did not answer in time. */
async function askForSleptPanes(windows: WslMoveWindows): Promise<SleptPanes | null> {
  const window = windows.mainWindow()
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
    throw new Error('wsl_move_window_unavailable')
  }
  // A reload (the release before a re-take) leaves no answerer until the new page subscribes.
  if (!(await waitForWslMoveSleptPanesAnswerer(window.webContents)) || window.isDestroyed()) {
    throw new Error('wsl_move_window_unavailable')
  }
  const requestId = randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => answer(null), SLEPT_PANES_TIMEOUT_MS)
    function answer(panes: SleptPanes | null): void {
      clearTimeout(timer)
      sleptPaneRequests.delete(requestId)
      resolve(panes)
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

/** The window's answer; an unparseable one fails the request rather than move without panes. */
export function answerWslMoveSleptPanes(requestId: string, value: unknown): void {
  sleptPaneRequests.get(requestId)?.(parseSleptPanes(value))
}
