import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DSH_TRANSCRIPT_IMPORT } from './dsh-transcript-import'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('DSH_TRANSCRIPT_IMPORT', () => {
  it('falls back to the DSH_HOME root Session History lists from before ~/.dsh', () => {
    const overrideHome = join(tmpdir(), 'custom-dsh-home')
    const accountHome = join(tmpdir(), 'managed-dsh-account')
    const defaultHome = join(homedir(), '.dsh')
    vi.stubEnv('DSH_HOME', overrideHome)
    const variable = 'DSH_HOME'

    expect(
      DSH_TRANSCRIPT_IMPORT.accountHomeCandidates({
        settings: {},
        selectedAccountHome: { variable, path: accountHome }
      })
    ).toEqual([
      { variable, path: accountHome },
      { variable, path: overrideHome },
      { variable, path: defaultHome }
    ])
  })

  it('deduplicates ~/.dsh when DSH_HOME is unset', () => {
    const accountHome = join(tmpdir(), 'managed-dsh-account')
    const defaultHome = join(homedir(), '.dsh')
    vi.stubEnv('DSH_HOME', '')
    const variable = 'DSH_HOME'

    expect(
      DSH_TRANSCRIPT_IMPORT.accountHomeCandidates({
        settings: {},
        selectedAccountHome: { variable, path: accountHome }
      })
    ).toEqual([
      { variable, path: accountHome },
      { variable, path: defaultHome }
    ])
  })
})
