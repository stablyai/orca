import { expect, it } from 'vitest'
import {
  pinchedTerminalTextScale,
  terminalFontPxForScale,
  terminalTextScaleForPx
} from './terminal-text-scales'

const pinch = (fromPx: number, toPx: number): number =>
  terminalFontPxForScale(pinchedTerminalTextScale(terminalTextScaleForPx(fromPx), toPx / 13))

it.each([
  // Why: 9 -> 8 and 25 -> 26 are exact one-point moves whose scale difference rounds below 1/13.
  [9, 8, 8],
  [25, 26, 26],
  [13, 12, 12],
  [13, 14, 14],
  [13, 12.1, 13],
  [13, 13.9, 13]
])('pinching from %i pt toward %f pt gives %i pt', (fromPx, toPx, expected) => {
  expect(pinch(fromPx, toPx)).toBe(expected)
})
