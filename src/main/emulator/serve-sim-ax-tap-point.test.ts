import { expect, it } from 'vitest'
import { mapAxPointToDevice } from './serve-sim-ax-tap-point'

it.each([
  ['portrait', 'portrait', { x: 0.1, y: 0.3 }],
  ['landscape', 'landscape_left', { x: 0.3, y: 0.9 }],
  ['landscape', 'landscape_right', { x: 0.7, y: 0.1 }],
  // The Home Screen stays portrait on a turned iPhone.
  ['portrait', 'landscape_left', { x: 0.1, y: 0.3 }],
  ['landscape', 'portrait', null],
  ['landscape', 'portrait_upside_down', null],
  ['portrait', undefined, null]
] as const)('maps a point of a %s app on a %s device', (app, device, expected) => {
  expect(mapAxPointToDevice({ x: 0.1, y: 0.3 }, app, device)).toEqual(expected)
})
