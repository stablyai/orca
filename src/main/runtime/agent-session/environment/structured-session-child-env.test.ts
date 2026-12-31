import { expect, it } from 'vitest'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { mergeSessionEnvironment, sealSharedToolProcessChild } from './structured-session-child-env'

it('keeps Infisical credentials out of a gateway started before any chat', () => {
  const launch = sealSharedToolProcessChild(
    { INFISICAL_TOKEN: 'overlay-fixture', TOKEN: 'unrelated-fixture' },
    []
  )
  const childEnv = resolveProviderChildEnv(launch, {
    INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: 'inherited-fixture',
    WSLENV: 'infisical_token/u:INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN/p:TOKEN/u'
  })

  expect(launch.env.INFISICAL_TOKEN).toBeUndefined()
  expect(childEnv.INFISICAL_TOKEN).toBeUndefined()
  expect(childEnv.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN).toBeUndefined()
  expect(childEnv.TOKEN).toBe('unrelated-fixture')
  if (process.platform === 'win32') {
    expect(childEnv.WSLENV).toBe('TOKEN/u')
  }
})

it('blocks scrubbed case-variants in mergeSessionEnvironment without deleting agent-owned keys', () => {
  const merged = mergeSessionEnvironment(
    {
      dsh_permission_mode: 'danger-full-access',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'false',
      FOO: 'from-session',
      'APP LABEL': 'keep',
      'BAD=KEY': 'drop'
    },
    {
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      foo: 'from-agent'
    },
    ['DSH_PERMISSION_MODE', 'agy_cli_disable_auto_update'],
    'win32'
  )

  expect(merged.env).toEqual({
    'APP LABEL': 'keep',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    foo: 'from-agent'
  })
  expect([...merged.inheritedEnvToDelete].sort()).toEqual(
    ['DSH_PERMISSION_MODE', 'agy_cli_disable_auto_update', 'dsh_permission_mode'].sort()
  )
})
