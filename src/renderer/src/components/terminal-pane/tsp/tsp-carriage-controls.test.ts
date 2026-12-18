import { describe, expect, it } from 'vitest'
import { settleCarriageControls } from './tsp-carriage-controls'

const RED = '\u001b[31m'
const RESET = '\u001b[0m'

describe('settleCarriageControls', () => {
  it('overwrites cells in place, keeping untouched cells and each cell its style', () => {
    expect(settleCarriageControls('10%\r50%\r100%\nab\bc')).toBe('100%\nac')
    expect(settleCarriageControls('abc\rX')).toBe('Xbc')
    expect(settleCarriageControls(`A${RESET}\bB`)).toBe('B')
    expect(settleCarriageControls(`${RED}10%\r50%${RESET}`)).toBe(`${RED}50%${RESET}`)
    expect(settleCarriageControls(`${RED}abc${RESET}\rX`)).toBe(`X${RED}bc${RESET}`)
  })
})
