/** A new WSL host starts with this desktop's agent permission, not the product default. */
import {
  AGENT_LAUNCH_PERMISSION_SEED_CAPABILITY,
  AGENT_LAUNCH_PERMISSION_SEED_V2_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { AgentLaunchSettingsMutation } from '#shared/agent-launch/choices/agent-launch-settings'
import {
  isAgentPermissionChoice,
  normalizeAgentPermissionOverrides,
  type AgentPermissionChoice,
  type AgentPermissionGlobalSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WslOrcadHostCapabilityVerdict } from '../../orcad/wsl-orcad-host-environments'

type WslHostPermissionSeed = {
  local: AgentPermissionGlobalSettings
  hostSupports: (capability: string) => Promise<WslOrcadHostCapabilityVerdict>
  call: (method: string, params: unknown) => Promise<RuntimeRpcResponse<unknown>>
}

async function hostSeedChoice(
  choice: AgentPermissionChoice,
  overrides: ReturnType<typeof normalizeAgentPermissionOverrides>,
  hostSupports: WslHostPermissionSeed['hostSupports']
): Promise<{
  choice: AgentPermissionChoice
  overrides: ReturnType<typeof normalizeAgentPermissionOverrides>
}> {
  const hasNewChoice =
    choice === 'dont-ask' || Object.values(overrides).some((entry) => entry === 'dont-ask')
  if (
    !hasNewChoice ||
    (await hostSupports(AGENT_LAUNCH_PERMISSION_SEED_V2_CAPABILITY)) === 'supported'
  ) {
    return { choice, overrides }
  }
  // Older hosts reject an unknown permission choice in the seed; Ask is their strictest choice.
  const legacy = (entry: AgentPermissionChoice): AgentPermissionChoice =>
    entry === 'dont-ask' ? 'ask' : entry
  return {
    choice: legacy(choice),
    overrides: normalizeAgentPermissionOverrides(
      Object.fromEntries(
        Object.entries(overrides).map(([agent, entry]) => [
          agent,
          entry === undefined ? undefined : legacy(entry)
        ])
      )
    )
  }
}

/**
 * Asks the host to take the local all-agents and per-agent choices. The host applies them only
 * while it is still at the product default, inside its own write, so a choice made there first wins.
 * Returns whether the request was sent.
 */
export async function seedWslHostAgentPermission(seed: WslHostPermissionSeed): Promise<boolean> {
  const choice = isAgentPermissionChoice(seed.local.agentPermissionDefault)
    ? seed.local.agentPermissionDefault
    : 'full-access'
  const overrides = normalizeAgentPermissionOverrides(seed.local.agentPermissionOverrides)
  if (choice === 'full-access' && Object.keys(overrides).length === 0) {
    return false
  }
  // Older hosts have no conditional write; an unconditional one could undo a choice made meanwhile.
  if ((await seed.hostSupports(AGENT_LAUNCH_PERMISSION_SEED_CAPABILITY)) !== 'supported') {
    return false
  }
  const mutation: AgentLaunchSettingsMutation = {
    type: 'seed-permission',
    ...(await hostSeedChoice(choice, overrides, seed.hostSupports))
  }
  const response = await seed.call('settings.mutateAgentLaunch', mutation)
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return true
}
