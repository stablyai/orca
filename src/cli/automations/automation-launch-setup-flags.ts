import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationLaunchSetupPatch } from '../../shared/automations/launch/automation-launch-types'
import { readSurfaceFlag } from '../agents/agent-launch-request'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_SURFACE_REFUSAL } from './automation-bot-create'
import { getExtraAgentArgsFlag } from './automation-extra-agent-args-flag'

export type AutomationLaunchSetupFlags = {
  extraAgentArgs?: string
  launchSetupPatch?: AutomationLaunchSetupPatch
}

/** --surface and --extra-agent-args as one write: the host refuses both fields together. */
export function getAutomationLaunchSetupFlags(
  flags: Map<string, string | boolean>
): AutomationLaunchSetupFlags {
  const extraAgentArgs = getExtraAgentArgsFlag(flags)
  const surface = readSurfaceFlag(flags)
  if (surface === undefined) {
    return { extraAgentArgs }
  }
  return {
    launchSetupPatch: {
      surface,
      ...(extraAgentArgs !== undefined
        ? { arguments: { kind: 'legacy-extras', value: extraAgentArgs } }
        : {})
    }
  }
}

export function refuseBotSurface(
  automation: Pick<Automation, 'bot'>,
  edit: AutomationLaunchSetupFlags
): void {
  if (automation.bot && edit.launchSetupPatch) {
    throw new RuntimeClientError('invalid_argument', BOT_SURFACE_REFUSAL)
  }
}
