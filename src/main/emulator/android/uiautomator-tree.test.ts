import { expect, it } from 'vitest'
import { parseUiAutomatorXml } from './uiautomator-tree'

const SIZE = { width: 1000, height: 2000 }

function dump(rotation: string, bounds: string): string {
  return `<?xml version='1.0' ?><hierarchy rotation="${rotation}"><node bounds="${bounds}" /></hierarchy>`
}

it.each([
  ['0', '[100,400][300,600]', { x: 0.1, y: 0.2, width: 0.2, height: 0.1 }],
  ['1', '[100,400][300,600]', { x: 0.05, y: 0.4, width: 0.1, height: 0.2 }],
  ['2', '[100,400][300,600]', { x: 0.1, y: 0.2, width: 0.2, height: 0.1 }],
  ['3', '[100,400][300,600]', { x: 0.05, y: 0.4, width: 0.1, height: 0.2 }],
  ['0', '[-100,1900][100,2100]', { x: -0.1, y: 0.95, width: 0.2, height: 0.1 }]
])('maps bounds at rotation %s to the 0..1 screen that tap uses', (rotation, bounds, frame) => {
  expect(parseUiAutomatorXml(dump(rotation, bounds), SIZE).children[0].frame).toEqual(frame)
})
