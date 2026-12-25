import { describe, expect, it } from 'vitest'
import { CODEM_ACP_DIALECT } from './codem-dialect'
import { CODEM_LAUNCH_SPEC } from '../../codem/codem-acp-launch-spec'

// A send that names a different model has no way to apply it: CodeM's ACP refuses
// session/set_model and session/set_config_option, and session/new reports no model selector.
// requiresModelWrite makes that send fail visibly instead of running on the launched model.
describe('CODEM_ACP_DIALECT', () => {
  it('requires a model write so a send cannot silently run another model', () => {
    expect(CODEM_ACP_DIALECT.requiresModelWrite).toBe(true)
    expect(CODEM_LAUNCH_SPEC.dialect).toBe(CODEM_ACP_DIALECT)
    expect(CODEM_LAUNCH_SPEC.launchesWithModel).toBe(true)
  })

  it('adds nothing else: no live mode setter, effort lane or model command', () => {
    expect(CODEM_ACP_DIALECT.permissionConfig).toBeUndefined()
    expect(CODEM_ACP_DIALECT.interactionModes).toBeUndefined()
    expect(CODEM_ACP_DIALECT.modelCommand).toBeUndefined()
    expect(CODEM_ACP_DIALECT.pinInitialModel).toBeUndefined()
  })
})
