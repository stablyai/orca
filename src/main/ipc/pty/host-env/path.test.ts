import { afterEach, describe, expect, it, vi } from 'vitest'
import { readInheritedPath } from './path'

const APPDIR = '/tmp/.mount_OrcaAb12'

describe('readInheritedPath', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it("drops main's AppImage mount when a sparse daemon env falls back to main's PATH", () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.stubEnv('APPDIR', APPDIR)
    vi.stubEnv('PATH', `${APPDIR}:${APPDIR}/usr/sbin:/usr/bin:/bin`)

    expect(readInheritedPath({}, 'linux')).toBe('/usr/bin:/bin')
    // An explicit PATH is the caller's, so it is passed through untouched.
    expect(readInheritedPath({ PATH: `${APPDIR}:/usr/bin` }, 'linux')).toBe(`${APPDIR}:/usr/bin`)
  })
})
