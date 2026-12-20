import { homedir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { expect, it } from 'vitest'
import { resolveEnvironmentSkillProviderRoots } from '../skills/providers/skill-provider-runtime-roots'
import { UNHARNESSED_LAUNCH_SPEC } from './unharnessed-acp-launch-spec'

const home = homedir()
const fallback = join(home, '.unharnessed')

it.each([
  ['~', fallback],
  [home, fallback],
  [dirname(home), fallback],
  [parse(home).root, fallback],
  ['~/custom', join(home, 'custom')]
])('pins Chat and skills to the same safe home for %s', async (value, expected) => {
  const launchEnv = { UNHARNESSED_CODING_AGENT_DIR: value }
  const account = await UNHARNESSED_LAUNCH_SPEC.account.resolve({ launchEnv, stateDirectory: home })
  expect(account).toEqual({ variable: 'UNHARNESSED_CODING_AGENT_DIR', path: expected })
  expect(resolveEnvironmentSkillProviderRoots(launchEnv).unharnessed).toBe(
    expected === fallback ? undefined : join(expected, 'skills')
  )
})
