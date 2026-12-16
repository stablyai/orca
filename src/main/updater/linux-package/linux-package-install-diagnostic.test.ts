import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { redactLinuxPackageInstallText } from './linux-package-install-diagnostic'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('redactLinuxPackageInstallText', () => {
  it('removes CSI sequences that use colon subparameters', () => {
    // Pin the redacted identity so the host username or home cannot rewrite the fixture.
    const homedir = '/home/orca-test-user'
    vi.spyOn(os, 'homedir').mockReturnValue(homedir)
    vi.spyOn(os, 'userInfo').mockReturnValue({
      uid: 1000,
      gid: 1000,
      username: 'orca-test-user',
      homedir,
      shell: null
    })
    const raw = '\u001b[38:2::255:85:85mred\u001b[0m \u001b[4:3mtext\u001b[4:0m'
    expect(redactLinuxPackageInstallText(raw, null)).toBe('red text')
  })
})
