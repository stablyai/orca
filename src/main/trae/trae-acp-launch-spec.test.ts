import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TRAE_LAUNCH_SPEC } from './trae-acp-launch-spec'

const account = TRAE_LAUNCH_SPEC.account
const stateDirectory = join(tmpdir(), 'orca-state')
const launchHome = join(tmpdir(), 'trae-launch-home')

describe('Trae account home', () => {
  it('uses the launch home without overriding Trae’s default sign-in lookup', async () => {
    const launchEnv = { HOME: launchHome, TRAECLI_HOME: undefined }
    const home = await account.resolve({ launchEnv, stateDirectory })

    expect(home).toEqual({ variable: 'TRAECLI_HOME', path: join(launchHome, '.trae') })
    expect(account.environment(home, { HOME: launchHome })).toEqual({ HOME: launchHome })
    expect(account.environment(home, { HOME: stateDirectory }).TRAECLI_HOME).toBe(
      join(launchHome, '.trae')
    )
  })

  it('keeps an explicitly selected account pinned', async () => {
    const launchEnv = { HOME: launchHome, TRAECLI_HOME: join(launchHome, '.trae') }
    const home = await account.resolve({ launchEnv, stateDirectory })

    expect(account.environment(home, launchEnv).TRAECLI_HOME).toBe(launchEnv.TRAECLI_HOME)
  })
})
