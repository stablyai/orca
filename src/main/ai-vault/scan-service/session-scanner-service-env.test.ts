import { describe, expect, it } from 'vitest'
import { buildAiVaultServiceEnv, buildRelayAiVaultServiceEnv } from './session-scanner-service-env'

describe('buildAiVaultServiceEnv', () => {
  it('forwards FACTORY_HOME_OVERRIDE so the scan child finds Droid sessions', () => {
    expect(
      buildAiVaultServiceEnv({ FACTORY_HOME_OVERRIDE: '/custom/droid' }, 'linux')
        .FACTORY_HOME_OVERRIDE
    ).toBe('/custom/droid')
  })

  it('forwards FREEHAND_HOME so the scan child finds relocated Freehand sessions', () => {
    expect(
      buildAiVaultServiceEnv({ FREEHAND_HOME: '/custom/freehand' }, 'linux').FREEHAND_HOME
    ).toBe('/custom/freehand')
    expect(
      buildRelayAiVaultServiceEnv({ FREEHAND_HOME: '/custom/freehand' }, 'linux').FREEHAND_HOME
    ).toBe('/custom/freehand')
  })
})
