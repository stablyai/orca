import { beforeEach, describe, expect, it, vi } from 'vitest'

type Rect = { x: number; y: number; width: number; height: number }
type FakeWindow = { getBounds: () => Rect }

const { getDisplayMatching, windowByContents } = vi.hoisted(() => ({
  getDisplayMatching: vi.fn(),
  windowByContents: new Map<unknown, FakeWindow>()
}))

vi.mock('electron', () => ({
  BaseWindow: class {},
  BrowserWindow: { fromWebContents: (contents: unknown) => windowByContents.get(contents) ?? null },
  WebContentsView: class {},
  app: { isReady: () => false, off: vi.fn(), prependListener: vi.fn() },
  screen: { getDisplayMatching: (bounds: Rect) => getDisplayMatching(bounds) }
}))

import { resolvePopupWindowPosition } from './popup-origin-bar-window'

const SECONDARY_WORK_AREA: Rect = { x: -1920, y: -1080, width: 1920, height: 1054 }

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: positioning only reads hostWebContents off the opener.
const guestContents = { hostWebContents: { id: 1 } } as unknown as Electron.WebContents
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: positioning only reads hostWebContents off the opener.
const hostedContents = { id: 2 } as unknown as Electron.WebContents
const openerWindow: FakeWindow = {
  getBounds: () => ({ x: -1199, y: -1080, width: 1920, height: 1080 })
}

beforeEach(() => {
  windowByContents.clear()
  getDisplayMatching.mockReset()
  getDisplayMatching.mockReturnValue({ workArea: SECONDARY_WORK_AREA })
})

describe('resolvePopupWindowPosition', () => {
  it('keeps a page-supplied position and never asks for displays', () => {
    const position = resolvePopupWindowPosition({ x: 50, y: 60, width: 500, height: 400 })

    expect(position).toEqual({ x: 50, y: 60 })
    expect(getDisplayMatching).not.toHaveBeenCalled()
  })

  it('centers the popup on the display of the opener guest window', () => {
    windowByContents.set(guestContents.hostWebContents, openerWindow)

    const position = resolvePopupWindowPosition({
      webContents: guestContents,
      width: 500,
      height: 400
    })

    expect(position).toEqual({ x: -1210, y: -770 })
    expect(getDisplayMatching).toHaveBeenCalledWith(openerWindow.getBounds())
  })

  it('lets Electron place the popup when the opener has no window', () => {
    const position = resolvePopupWindowPosition({ width: 500, height: 400 })

    expect(position).toEqual({})
  })

  it('lets Electron place the popup when display data is unavailable', () => {
    windowByContents.set(hostedContents, openerWindow)
    getDisplayMatching.mockReturnValue(null)

    const position = resolvePopupWindowPosition({
      webContents: hostedContents,
      width: 500,
      height: 400
    })

    expect(position).toEqual({})
  })

  it('lets Electron place the popup when screen queries throw', () => {
    windowByContents.set(hostedContents, openerWindow)
    getDisplayMatching.mockImplementation(() => {
      throw new Error('screen unavailable')
    })

    const position = resolvePopupWindowPosition({
      webContents: hostedContents,
      width: 500,
      height: 400
    })

    expect(position).toEqual({})
  })
})
