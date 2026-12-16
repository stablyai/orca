import { describe, expect, it } from 'vitest'
import { applyAutomationLaunchSetupPatch } from '../../shared/automations/launch/automation-launch-setup'
import { getAutomationLaunchSetupFlags } from './automation-launch-setup-flags'

describe('getAutomationLaunchSetupFlags', () => {
  it('saves --surface with --extra-agent-args through the host launch setup', () => {
    for (const surface of ['chat', 'terminal'] as const) {
      const flags = new Map<string, string | boolean>([
        ['surface', surface],
        ['extra-agent-args', '--model opus']
      ])
      const saved = applyAutomationLaunchSetupPatch({
        agentId: 'claude',
        ...getAutomationLaunchSetupFlags(flags)
      })
      expect(saved.surface).toBe(surface)
      expect(saved.extraAgentArgs).toBe('--model opus')
    }
  })
})
