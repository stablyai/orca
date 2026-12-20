import { homedir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveEnvironmentSkillProviderRoots } from '../skills/providers/skill-provider-runtime-roots'
import { resolveSkillProviderRoots } from '../runtime/integrations/skill/runtime-skill-install-authority'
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

it('uses the Chat launch override for global skills without applying it to other providers', async () => {
  const launchEnv = { UNHARNESSED_CODING_AGENT_DIR: '~/configured', GROK_HOME: '~/configured' }
  const host = { getSettings: () => ({ agentDefaultEnv: { unharnessed: launchEnv } }) }
  const account = await UNHARNESSED_LAUNCH_SPEC.account.resolve({ launchEnv, stateDirectory: home })
  const roots = await resolveSkillProviderRoots(host, { scope: 'global', homeDirectory: home })
  expect(account).toMatchObject({ path: join(home, 'configured') })
  expect(roots.unharnessed).toBe(join(home, 'configured', 'skills'))
  expect(roots.grok).toBe(resolveEnvironmentSkillProviderRoots().grok)
})

it('keeps the host home for both Chat and skills when the per-agent field is cleared', async () => {
  vi.stubEnv('UNHARNESSED_CODING_AGENT_DIR', '~/host-agent')
  try {
    const launchEnv = { UNHARNESSED_CODING_AGENT_DIR: '  ' }
    const host = { getSettings: () => ({ agentDefaultEnv: { unharnessed: launchEnv } }) }
    const account = await UNHARNESSED_LAUNCH_SPEC.account.resolve({
      launchEnv,
      stateDirectory: home
    })
    const roots = await resolveSkillProviderRoots(host, { scope: 'global', homeDirectory: home })
    expect(account).toMatchObject({ path: join(home, 'host-agent') })
    expect(roots.unharnessed).toBe(join(home, 'host-agent', 'skills'))
  } finally {
    vi.unstubAllEnvs()
  }
})
