import { expect, it } from 'vitest'
import { mergeSessionEnvironment } from './structured-session-child-env'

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
