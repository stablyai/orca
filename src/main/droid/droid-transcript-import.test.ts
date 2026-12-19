import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DROID_TRANSCRIPT_IMPORT } from './droid-transcript-import'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('DROID_TRANSCRIPT_IMPORT', () => {
  it('falls back to the FACTORY_HOME_OVERRIDE home Session History lists from', () => {
    const overrideHome = join(tmpdir(), 'custom-droid-home')
    const accountHome = join(tmpdir(), 'managed-droid-account')
    vi.stubEnv('FACTORY_HOME_OVERRIDE', overrideHome)
    const variable = 'FACTORY_HOME_OVERRIDE'
    expect(
      DROID_TRANSCRIPT_IMPORT.accountHomeCandidates({
        settings: {},
        selectedAccountHome: { variable, path: accountHome }
      })
    ).toEqual([
      { variable, path: accountHome },
      { variable, path: overrideHome }
    ])
  })
})
