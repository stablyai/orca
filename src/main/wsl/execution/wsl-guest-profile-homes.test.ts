import { describe, expect, it } from 'vitest'
import { parseWslGuestAgentProfileHomes } from './wsl-guest-profile-homes'

describe('parseWslGuestAgentProfileHomes', () => {
  it('reads trimmed profile homes from the probe fields', () => {
    expect(
      parseWslGuestAgentProfileHomes([' /home/u/.hermes ', '/home/u/.codex', 'custom'])
    ).toEqual({
      hermesHome: '/home/u/.hermes',
      codexHome: '/home/u/.codex',
      piConfigDir: 'custom'
    })
  })

  it('drops invalid values without discarding the other homes', () => {
    expect(parseWslGuestAgentProfileHomes(['/home/u/.hermes', 'bad\nhome', ''])).toEqual({
      hermesHome: '/home/u/.hermes'
    })
    expect(parseWslGuestAgentProfileHomes(['', '   ', ''])).toBeNull()
    expect(parseWslGuestAgentProfileHomes([`/${'x'.repeat(4_096)}`, '', ''])).toBeNull()
  })
})
