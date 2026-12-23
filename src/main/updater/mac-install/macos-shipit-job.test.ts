import { describe, expect, it } from 'vitest'
import { isShipItJobDisabled } from './macos-shipit-job'

const listing = (state: string): string =>
  `\n\tdisabled services = {\n\t\t"com.apple.Siri.agent" => disabled\n\t\t"com.stablyai.orca.ShipIt" => ${state}\n\t\t"com.stablyai.orca.ShipIt.old" => disabled\n\t}\n`

describe('isShipItJobDisabled', () => {
  it.each([
    ['disabled', true],
    ['true', true],
    ['enabled', false],
    ['false', false]
  ])('reads "%s" as %s', (state, expected) => {
    expect(isShipItJobDisabled(listing(state), 'com.stablyai.orca')).toBe(expected)
  })

  it('ignores disabled jobs of other apps', () => {
    expect(isShipItJobDisabled(listing('disabled'), 'com.stablyai')).toBe(false)
  })
})
