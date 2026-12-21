import { assertAutomationExtraAgentArgs } from '../../../src/shared/automations/launch/automation-extra-agent-args-record'
import { isTuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent-config'
import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import type { AutomationDraft } from './automation-draft'

// The host checks arguments for an agent or surface this build doesn't know.
export function assertKnownExtraAgentArgs(draft: AutomationDraft): void {
  const { agentId, surface } = draft
  if (
    isTuiAgent(agentId) &&
    (surface === undefined || surface === 'chat' || surface === 'terminal')
  ) {
    assertAutomationExtraAgentArgs({ ...draft, agentId, surface })
  }
}

export function automationCreateLaunchFields(
  surface: AutomationDraft['surface'],
  extraAgentArgs: string | undefined
): Pick<RpcSendParams<'automation.create'>, 'extraAgentArgs' | 'launchSetupPatch'> {
  if (surface !== 'chat' && surface !== 'terminal') {
    return { extraAgentArgs }
  }
  return {
    launchSetupPatch: {
      surface,
      ...(extraAgentArgs
        ? { arguments: { kind: 'legacy-extras' as const, value: extraAgentArgs } }
        : {})
    }
  }
}
