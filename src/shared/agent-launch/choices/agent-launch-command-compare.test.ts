import { describe, expect, it } from 'vitest'
import { AgentLaunchSettingsMutation as MutationParams } from '../../rpc-contract/agent-launch/agent-launch-settings-params'
import {
  agentLaunchSettingsMutationUpdates,
  type AgentLaunchSettingsMutation,
  type AgentLaunchSettingsSource
} from './agent-launch-settings'

const SAVED: AgentLaunchSettingsSource = { agentCmdOverrides: { claude: '  cc  ', codex: 'cx' } }

/** What the host's settings write does: reduce against the current settings, then merge. */
function apply(settings: AgentLaunchSettingsSource, mutation: AgentLaunchSettingsMutation) {
  return { ...settings, ...agentLaunchSettingsMutationUpdates(settings, mutation, 'linux') }
}

describe("a host clearing a chat's failed custom Command", () => {
  it('clears it only while the saved Command is still the one that failed', () => {
    const reset: AgentLaunchSettingsMutation = {
      type: 'command',
      agent: 'claude',
      value: '',
      expected: 'cc'
    }
    expect(MutationParams.safeParse(reset).success).toBe(true)
    expect(apply(SAVED, reset).agentCmdOverrides).toEqual({ codex: 'cx' })
    const newer: AgentLaunchSettingsSource = { agentCmdOverrides: { claude: 'cc --fixed' } }
    expect(apply(newer, reset).agentCmdOverrides).toEqual({ claude: 'cc --fixed' })
  })
})
