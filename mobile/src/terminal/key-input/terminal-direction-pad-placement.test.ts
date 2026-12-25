import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DIRECTION_PAD_PLACEMENT,
  parseTerminalDirectionPadPlacement
} from './terminal-direction-pad-placement'

describe('parseTerminalDirectionPadPlacement', () => {
  it('round-trips open state with position and lock', () => {
    const placement = { left: 42, bottom: 24, locked: true, open: true }
    expect(parseTerminalDirectionPadPlacement(JSON.stringify(placement))).toEqual(placement)
  })

  it('defaults legacy records without open to false', () => {
    expect(parseTerminalDirectionPadPlacement('{"left":42,"bottom":24,"locked":true}')).toEqual({
      left: 42,
      bottom: 24,
      locked: true,
      open: false
    })
  })

  it('coerces non-boolean open values to false', () => {
    expect(parseTerminalDirectionPadPlacement('{"left":10,"bottom":20,"open":"true"}')).toEqual({
      left: 10,
      bottom: 20,
      locked: false,
      open: false
    })
    expect(parseTerminalDirectionPadPlacement('{"left":10,"bottom":20,"open":1}')).toEqual({
      left: 10,
      bottom: 20,
      locked: false,
      open: false
    })
  })

  it('returns default placement for null or invalid json', () => {
    expect(parseTerminalDirectionPadPlacement(null)).toEqual(DEFAULT_DIRECTION_PAD_PLACEMENT)
    expect(parseTerminalDirectionPadPlacement('{bad')).toEqual(DEFAULT_DIRECTION_PAD_PLACEMENT)
  })
})
