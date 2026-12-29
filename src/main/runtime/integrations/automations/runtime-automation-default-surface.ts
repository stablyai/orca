import { hasExtraAgentArgs } from '#shared/agent-launch/startup/automation-extra-agent-args'
import { applyAutomationLaunchSetupPatch } from '#shared/automations/launch/automation-launch-setup'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeAutomationCreateInput } from './runtime-automation-run-context'
import type { RuntimeAutomationTarget } from './runtime-automation-target'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'

export type AutomationChatSupport = (
  target: RuntimeAutomationTarget,
  agent: TuiAgent
) => Promise<boolean>

export async function defaultAutomationLaunchSetup(
  store: RuntimeStore,
  target: RuntimeAutomationTarget,
  input: RuntimeAutomationCreateInput,
  support: { supportsAutomationChat?: AutomationChatSupport }
): Promise<RuntimeAutomationCreateInput> {
  if (input.bot) {
    return input
  }
  let setup: ReturnType<typeof applyAutomationLaunchSetupPatch>
  try {
    setup = applyAutomationLaunchSetupPatch(input)
  } catch {
    // Persistence validates the patch after checking for idempotent replays.
    return input
  }
  if (
    setup.surface ||
    hasExtraAgentArgs(setup.extraAgentArgs) ||
    hasExtraAgentArgs(setup.agentArgs)
  ) {
    return input
  }
  const { decideAgentLaunchMode } = await import('../../../agent-launch/agent-launch-mode')
  const initial = decideAgentLaunchMode({
    placement: { agent: input.agentId },
    settings: store.getSettings()
  })
  const chat =
    initial.mode === 'structured' &&
    (!isTuiAgent(input.agentId) ||
      Boolean(await support.supportsAutomationChat?.(target, input.agentId).catch(() => false)))
  return {
    ...input,
    extraAgentArgs: undefined,
    launchSetupPatch: { ...input.launchSetupPatch, surface: chat ? 'chat' : 'terminal' }
  }
}
