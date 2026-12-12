import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMMAND_CODE_LAUNCH_SPEC } from './command-code-acp-launch-spec'

describe('Command Code account home', () => {
  it('pins the home Command Code reads and rejects a launch under a different one', async () => {
    const spec = COMMAND_CODE_LAUNCH_SPEC
    const home = await spec.account.resolve({
      launchEnv: { HOME: '/home/a' },
      stateDirectory: '/state'
    })
    expect(home).toEqual({ variable: 'COMMAND_CODE_HOME', path: join('/home/a', '.commandcode') })
    expect(spec.account.environment(home, { HOME: '/home/a' })).toEqual({ HOME: '/home/a' })
    expect(() => spec.account.environment(home, { HOME: '/home/b' })).toThrow(/different HOME/)
  })

  it('uses USERPROFILE when HOME is unset', async () => {
    const home = await COMMAND_CODE_LAUNCH_SPEC.account.resolve({
      launchEnv: { USERPROFILE: 'C:\\Users\\a' },
      stateDirectory: '/state'
    })
    expect(home).toEqual({
      variable: 'COMMAND_CODE_HOME',
      path: join('C:\\Users\\a', '.commandcode')
    })
  })
})
