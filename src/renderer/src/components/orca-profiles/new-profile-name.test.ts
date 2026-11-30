import { describe, expect, it } from 'vitest'
import { nextNewProfileName } from './new-profile-name'

describe('nextNewProfileName', () => {
  it('uses the plain default while no profile has claimed it', () => {
    expect(nextNewProfileName(['Personal', 'Work'])).toBe('New Profile')
  })

  it('numbers past the highest taken default, so gaps never reuse a name', () => {
    expect(nextNewProfileName(['New Profile'])).toBe('New Profile 2')
    expect(nextNewProfileName(['New Profile', 'New Profile 3'])).toBe('New Profile 4')
  })

  it('ignores names that merely resemble the default', () => {
    expect(nextNewProfileName(['New Profile Backup', 'My New Profile 9'])).toBe('New Profile')
  })
})
