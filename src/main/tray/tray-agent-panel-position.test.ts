import { describe, expect, it } from 'vitest'
import {
  PANEL_WIDTH,
  macPanelBounds,
  resolveWindowsTrayAnchor,
  windowsPanelBounds
} from './tray-agent-panel-position'

const SCREEN = { x: 0, y: 0, width: 1920, height: 1080 }
const TASKBAR = 48

function icon(x: number, y: number): { x: number; y: number; width: number; height: number } {
  return { x, y, width: 24, height: 24 }
}

describe('macPanelBounds', () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 }

  it('opens under the menu-bar icon at its left edge', () => {
    expect(macPanelBounds({ x: 1000, y: 0, width: 24, height: 24 }, workArea, 300)).toEqual({
      x: 1000,
      y: 25,
      width: PANEL_WIDTH,
      height: 300
    })
  })

  it('shifts inward near the right screen edge', () => {
    expect(macPanelBounds({ x: 1400, y: 0, width: 24, height: 24 }, workArea, 300).x).toBe(
      1440 - PANEL_WIDTH
    )
  })
})

describe('windowsPanelBounds', () => {
  it('sits 8px above a bottom taskbar, centred on the icon', () => {
    const display = { bounds: SCREEN, workArea: { ...SCREEN, height: 1080 - TASKBAR } }
    expect(windowsPanelBounds(icon(1700, 1044), display, 300)).toEqual({
      x: 1712 - PANEL_WIDTH / 2,
      y: 1080 - TASKBAR - 8 - 300,
      width: PANEL_WIDTH,
      height: 300
    })
  })

  it('keeps inside the screen when the icon is near its right edge', () => {
    const display = { bounds: SCREEN, workArea: { ...SCREEN, height: 1080 - TASKBAR } }
    expect(windowsPanelBounds(icon(1880, 1044), display, 300).x).toBe(1920 - PANEL_WIDTH)
  })

  it('sits 8px below a top taskbar', () => {
    const display = { bounds: SCREEN, workArea: { ...SCREEN, y: TASKBAR, height: 1080 - TASKBAR } }
    expect(windowsPanelBounds(icon(1700, 12), display, 300).y).toBe(TASKBAR + 8)
  })

  it('sits 8px right of a left taskbar, centred on the icon vertically', () => {
    const display = { bounds: SCREEN, workArea: { ...SCREEN, x: TASKBAR, width: 1920 - TASKBAR } }
    expect(windowsPanelBounds(icon(12, 900), display, 300)).toMatchObject({
      x: TASKBAR + 8,
      y: 912 - 150
    })
  })

  it('sits 8px left of a right taskbar, kept above the screen bottom', () => {
    const display = { bounds: SCREEN, workArea: { ...SCREEN, width: 1920 - TASKBAR } }
    expect(windowsPanelBounds(icon(1884, 1040), display, 300)).toMatchObject({
      x: 1920 - TASKBAR - 8 - PANEL_WIDTH,
      y: 1080 - 300
    })
  })

  it('keeps off an auto-hidden bottom taskbar by opening above the icon', () => {
    const display = { bounds: SCREEN, workArea: SCREEN }
    expect(windowsPanelBounds(icon(1700, 1044), display, 300).y).toBe(1044 - 8 - 300)
  })

  it('finds an auto-hidden top taskbar from the icon', () => {
    const display = { bounds: SCREEN, workArea: SCREEN }
    expect(windowsPanelBounds(icon(1700, 12), display, 300).y).toBe(12 + 24 + 8)
  })

  it('prefers the reserved edge nearest the icon when another app bar also reserves one', () => {
    const display = {
      bounds: SCREEN,
      workArea: { x: 200, y: 0, width: 1720, height: 1080 - TASKBAR }
    }
    expect(windowsPanelBounds(icon(1700, 1044), display, 300).y).toBe(1080 - TASKBAR - 8 - 300)
  })

  it('caps the height at 80% of the work area on a second screen', () => {
    const second = { x: 1920, y: 0, width: 1280, height: 720 }
    const display = { bounds: second, workArea: { ...second, height: 720 - TASKBAR } }
    expect(windowsPanelBounds(icon(3000, 684), display, 5000)).toMatchObject({
      y: 720 - TASKBAR - 8 - Math.round((720 - TASKBAR) * 0.8),
      height: Math.round((720 - TASKBAR) * 0.8)
    })
  })
})

describe('resolveWindowsTrayAnchor', () => {
  const cursor = { x: 1500, y: 1060 }

  it('uses the icon frame when it is on a screen', () => {
    expect(resolveWindowsTrayAnchor(icon(1700, 1044), cursor, [SCREEN])).toEqual(icon(1700, 1044))
  })

  it('falls back to the click point when the frame is empty', () => {
    expect(resolveWindowsTrayAnchor({ x: 0, y: 0, width: 0, height: 0 }, cursor, [SCREEN])).toEqual(
      { x: 1500, y: 1060, width: 0, height: 0 }
    )
  })

  it('falls back to the click point when the frame is off every screen', () => {
    expect(resolveWindowsTrayAnchor(icon(5000, 5000), cursor, [SCREEN])).toEqual({
      x: 1500,
      y: 1060,
      width: 0,
      height: 0
    })
  })
})
