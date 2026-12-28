import { describe, expect, it } from 'vitest'
import { isMacProtectedWatchRoot } from './passive-macos-app-data-access'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

describe('isMacProtectedWatchRoot', () => {
  it('matches store roots, descendants and case variants on a local Mac only', () => {
    expect(isMacProtectedWatchRoot('/Users/u/Library/Containers', true, MAC)).toBe(true)
    expect(isMacProtectedWatchRoot('/Users/u/Library/Containers/com.app/Data', true, MAC)).toBe(
      true
    )
    expect(isMacProtectedWatchRoot('/Users/u/library/group containers', true, MAC)).toBe(true)
    expect(isMacProtectedWatchRoot('/Users/u/Library/Containers', false, MAC)).toBe(false)
    expect(isMacProtectedWatchRoot('/Users/u/Library/Containers', true, 'X11; Linux')).toBe(false)
    expect(isMacProtectedWatchRoot('/Users/u/Library/ContainersX', true, MAC)).toBe(false)
  })
})
