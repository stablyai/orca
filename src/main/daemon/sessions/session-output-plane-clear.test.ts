import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle } from './session-subprocess-handle'
import { SessionOutputPlane } from './session-output-plane'

const originalPlatform = process.platform

function withPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

function clearSubprocess(foregroundProcess: string) {
  const write = vi.fn()
  const subprocess = { getForegroundProcess: () => foregroundProcess, write }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plane only reads getForegroundProcess and write from the handle.
  return { subprocess: subprocess as unknown as SubprocessHandle, write }
}

function planeAtEmptyPrompt(requestRepaint: () => void): SessionOutputPlane {
  const plane = new SessionOutputPlane({
    cols: 80,
    rows: 24,
    repaintAfterClear: { requestRepaint }
  })
  plane.emit({ data: '\r\n> ', rawStartSeq: 0, rawEndSeq: 4, transformed: false })
  return plane
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
})

describe('SessionOutputPlane.clearScrollback repaint decision on Windows', () => {
  it('repaints a non-PowerShell program at an empty prompt, whose Ctrl+L nudge never fires', () => {
    withPlatform('win32')
    const repaint = vi.fn()
    const plane = planeAtEmptyPrompt(repaint)
    const { subprocess, write } = clearSubprocess('cmd.exe')

    plane.clearScrollback(subprocess, false)

    expect(plane.isCursorOnEmptyPromptLine()).toBe(true)
    expect(write).not.toHaveBeenCalled()
    expect(repaint).toHaveBeenCalledOnce()
  })

  it('falls back to a resize repaint while PowerShell startup still gates writes', () => {
    withPlatform('win32')
    const repaint = vi.fn()
    const plane = planeAtEmptyPrompt(repaint)
    const { subprocess, write } = clearSubprocess('pwsh.exe')

    plane.clearScrollback(subprocess, true)

    expect(write).not.toHaveBeenCalled()
    expect(repaint).toHaveBeenCalledOnce()
  })

  it('leaves an empty PowerShell prompt to its Ctrl+L nudge', () => {
    withPlatform('win32')
    const repaint = vi.fn()
    const plane = planeAtEmptyPrompt(repaint)
    const { subprocess, write } = clearSubprocess('pwsh.exe')

    plane.clearScrollback(subprocess, false)

    expect(write).toHaveBeenCalledWith('\x0c')
    expect(repaint).not.toHaveBeenCalled()
  })
})
