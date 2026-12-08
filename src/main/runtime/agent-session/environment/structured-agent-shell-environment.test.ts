import { expect, it } from 'vitest'
import { structuredAgentBaseEnvironment } from './structured-agent-shell-environment'

it('drops the compatibility layer Windows applied to Orca.exe from a chat agent (#58145)', () => {
  const env = structuredAgentBaseEnvironment({
    shellEnv: {},
    policy: { inheritAll: false, names: [] },
    processEnv: { __COMPAT_LAYER: 'DetectorsAppHealth', PATH: 'C:\\Windows' },
    platform: 'win32'
  })

  expect(env.__COMPAT_LAYER).toBeUndefined()
})
