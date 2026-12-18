import { describe, expect, it } from 'vitest'
import { buildAiVaultServiceEnv } from './session-scanner-service-env'

describe('buildAiVaultServiceEnv', () => {
  it('forwards FACTORY_HOME_OVERRIDE so the scan child finds Droid sessions', () => {
    expect(
      buildAiVaultServiceEnv({ FACTORY_HOME_OVERRIDE: '/custom/droid' }, 'linux')
        .FACTORY_HOME_OVERRIDE
    ).toBe('/custom/droid')
  })
})
