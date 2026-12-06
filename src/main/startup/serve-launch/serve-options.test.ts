import { expect, it } from 'vitest'
import { getServeOptions } from './serve-options'

it('rejects a whitespace-only Electron serve port', () => {
  expect(() => getServeOptions(['--serve-port', ' '])).toThrow(/Invalid --serve-port value/)
})
