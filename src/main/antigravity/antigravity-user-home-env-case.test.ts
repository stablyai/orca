import { describe, expect, it } from 'vitest'
import { antigravityUserHome } from './antigravity-chat-user-skills'

describe('antigravityUserHome Windows environment variable casing', () => {
  it('reads mixed-case UserProfile on Windows', () => {
    const home = antigravityUserHome({ UserProfile: 'C:\\Users\\Alice' }, 'win32')
    expect(home).toBe('C:\\Users\\Alice')
  })

  it('reads lowercase userprofile on Windows', () => {
    const home = antigravityUserHome({ userprofile: 'C:\\Users\\Bob' }, 'win32')
    expect(home).toBe('C:\\Users\\Bob')
  })

  it('reads mixed-case HomeDrive and HomePath when UserProfile is absent on Windows', () => {
    const home = antigravityUserHome({ HomeDrive: 'D:', HomePath: '\\Users\\Charlie' }, 'win32')
    expect(home).toBe('D:\\Users\\Charlie')
  })

  it('prefers exact-case USERPROFILE over differently-cased UserProfile on Windows', () => {
    const home = antigravityUserHome(
      { UserProfile: 'C:\\Users\\Lower', USERPROFILE: 'C:\\Users\\Upper' },
      'win32'
    )
    expect(home).toBe('C:\\Users\\Upper')
  })

  it('keeps HOME exact-case on POSIX platforms', () => {
    const home = antigravityUserHome({ HOME: '/Users/alice', home: '/Users/wrong' }, 'darwin')
    expect(home).toBe('/Users/alice')
  })
})
