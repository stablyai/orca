import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SleptPanesApi from './wsl-move-orchestrator-slept-panes'

type Send = (channel: string, payload: { requestId: string }) => void
type Contents = EventEmitter & { send: ReturnType<typeof vi.fn<Send>>; isDestroyed: () => boolean }
const page = vi.hoisted(() => {
  const current: { contents: unknown } = { contents: null }
  return current
})

vi.mock('../../window/app-window-registry', () => ({
  mainWindow: () => ({ isDestroyed: () => false, webContents: page.contents })
}))

let sleptPanes: typeof SleptPanesApi
let contents: Contents

const navigate = (isMainFrame: boolean, isSameDocument: boolean) =>
  contents.emit('did-start-navigation', { isMainFrame, isSameDocument })

/** Answers the request the window was sent, as the renderer does. */
function answerSent(panes: unknown): void {
  const requestId = contents.send.mock.calls.at(-1)?.[1].requestId ?? ''
  sleptPanes.answerWslMoveSleptPanes(requestId, panes)
}

describe("asking the window for a move's slept panes", () => {
  beforeEach(async () => {
    vi.resetModules()
    contents = Object.assign(new EventEmitter(), {
      send: vi.fn<Send>(),
      isDestroyed: () => false
    })
    page.contents = contents
    sleptPanes = await import('./wsl-move-orchestrator-slept-panes')
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for the reloaded page to subscribe before asking it', async () => {
    sleptPanes.noteWslMoveSleptPanesAnswerer(contents)
    // The release reloads the window; the new page has not subscribed yet.
    navigate(true, false)
    const asked = sleptPanes.requestSleptPanes()
    await Promise.resolve()
    expect(contents.send).not.toHaveBeenCalled()
    sleptPanes.noteWslMoveSleptPanesAnswerer(contents)
    await vi.waitFor(() => expect(contents.send).toHaveBeenCalledTimes(1))
    answerSent([{ paneKey: 'tab:1', sessionId: 's1' }])
    await expect(asked).resolves.toEqual([{ paneKey: 'tab:1', sessionId: 's1' }])
  })

  it('keeps asking a window whose subframes or in-page links navigate', async () => {
    sleptPanes.noteWslMoveSleptPanesAnswerer(contents)
    navigate(false, false)
    navigate(true, true)
    const asked = sleptPanes.requestSleptPanes()
    await vi.waitFor(() => expect(contents.send).toHaveBeenCalledTimes(1))
    answerSent([])
    await expect(asked).resolves.toEqual([])
  })

  it('gives up as a window that cannot answer when no page subscribes in time', async () => {
    vi.useFakeTimers()
    const asked = sleptPanes.requestSleptPanes()
    const failed = expect(asked).rejects.toThrow('wsl_move_window_unavailable')
    await vi.advanceTimersByTimeAsync(sleptPanes.SLEPT_PANES_ANSWERER_WAIT_MS)
    await failed
    expect(contents.send).not.toHaveBeenCalled()
  })
})
