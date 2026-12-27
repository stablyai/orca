import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import type { AutomationDraft } from './automation-draft'

export type UpdateFields = RpcSendParams<'automation.update'>['updates']

export function automationCreateLaunchFields(
  surface: AutomationDraft['surface'],
  fields: UpdateFields
): UpdateFields {
  if (surface !== 'chat' && surface !== 'terminal') {
    return fields
  }
  const { extraAgentArgs, ...rest } = fields
  return {
    ...rest,
    launchSetupPatch: {
      surface,
      ...(extraAgentArgs ? { arguments: { kind: 'legacy-extras', value: extraAgentArgs } } : {})
    }
  }
}
