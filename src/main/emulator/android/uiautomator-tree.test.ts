import { describe, expect, it } from 'vitest'
import { parseUiAutomatorXml } from './uiautomator-tree'

const SIZE = { width: 1000, height: 2000 }

function dump(rotation: string, bounds: string): string {
  return `<?xml version='1.0' ?><hierarchy rotation="${rotation}"><node bounds="${bounds}" /></hierarchy>`
}

describe('parseUiAutomatorXml frames', () => {
  it.each([
    ['0', '[100,400][300,600]', { x: 0.1, y: 0.2, width: 0.2, height: 0.1 }],
    ['1', '[100,400][300,600]', { x: 0.05, y: 0.4, width: 0.1, height: 0.2 }],
    ['2', '[100,400][300,600]', { x: 0.1, y: 0.2, width: 0.2, height: 0.1 }],
    ['3', '[100,400][300,600]', { x: 0.05, y: 0.4, width: 0.1, height: 0.2 }],
    ['0', '[-100,1900][100,2100]', { x: -0.1, y: 0.95, width: 0.2, height: 0.1 }]
  ])('maps bounds at rotation %s to the 0..1 screen that tap uses', (rotation, bounds, frame) => {
    expect(parseUiAutomatorXml(dump(rotation, bounds), SIZE).children[0].frame).toEqual(frame)
  })

  it('keeps pixel bounds and leaves out frames when the screen size is unknown', () => {
    expect(parseUiAutomatorXml(dump('0', '[100,400][300,600]'), null).children[0]).toEqual({
      bounds: { left: 100, top: 400, right: 300, bottom: 600 },
      children: []
    })
  })
})
