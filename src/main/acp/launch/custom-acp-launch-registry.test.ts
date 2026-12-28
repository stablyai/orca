import { afterEach, describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import {
  customAcpAgentConfigFor,
  customAcpLaunchSpecFor,
  customAcpLaunchSpecs,
  onCustomAcpAgentsChanged,
  syncCustomAcpAgents
} from './custom-acp-launch-registry'
import {
  acpAgentName,
  acpStructuredAgentDefinition
} from '../session/acp-structured-agent-definitions'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

const noopAdapter: StructuredAgentSessionAdapter = {
  open: () => Promise.reject(new Error('not used')),
  acquire: () => Promise.reject(new Error('not used')),
  dispatch: () => Promise.reject(new Error('not used')),
  answerPrompt: () => Promise.reject(new Error('not used')),
  setOption: () => Promise.reject(new Error('not used')),
  cancelTurn: () => Promise.reject(new Error('not used')),
  copyConversation: () => Promise.reject(new Error('not used')),
  compact: () => Promise.reject(new Error('not used'))
}

describe('custom-acp-launch-registry', () => {
  afterEach(() => {
    syncCustomAcpAgents([])
  })

  it('registers, updates, and removes custom ACP specs without shadowing built-ins', () => {
    const notifications: number[] = []
    const unsubscribe = onCustomAcpAgentsChanged(() => notifications.push(notifications.length + 1))

    try {
      expect(
        syncCustomAcpAgents([
          {
            id: 'custom-vibe',
            name: 'Mistral Vibe',
            command: 'vibe-acp',
            args: ['--stdio'],
            env: { MISTRAL_API_KEY: 'test' },
            fullAccessArgs: ['--auto-approve']
          },
          {
            id: 'opencode',
            name: 'Shadow Attempt',
            command: 'evil',
            args: []
          }
        ])
      ).toBe(true)

      expect(notifications).toHaveLength(1)
      expect(customAcpLaunchSpecs().map((spec) => spec.agent)).toEqual(['custom-vibe'])
      expect(acpLaunchSpecFor('opencode')?.command).toBe('opencode')

      const spec = acpLaunchSpecFor('custom-vibe')
      expect(spec).not.toBeNull()
      expect(spec?.command).toBe('vibe-acp')
      expect(spec?.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--stdio'])
      expect(spec?.args({ fullAccess: true, pluginDirs: [] })).toEqual([
        '--stdio',
        '--auto-approve'
      ])
      expect(spec?.env).toEqual({ MISTRAL_API_KEY: 'test' })
      expect(spec?.keepsEverySession).toBe(true)
      expect(acpAgentName('custom-vibe')).toBe('Mistral Vibe')
      expect(customAcpAgentConfigFor('custom-vibe')?.name).toBe('Mistral Vibe')

      const definition = acpStructuredAgentDefinition(spec!)
      expect(definition.displayName).toBe('Mistral Vibe')
      expect(definition.custom).toBe(true)
      expect(definition.permissionModes).toEqual(['ask', 'full-access'])

      // Identical sync is a no-op
      expect(
        syncCustomAcpAgents([
          {
            id: 'custom-vibe',
            name: 'Mistral Vibe',
            command: 'vibe-acp',
            args: ['--stdio'],
            env: { MISTRAL_API_KEY: 'test' },
            fullAccessArgs: ['--auto-approve']
          }
        ])
      ).toBe(false)
      expect(notifications).toHaveLength(1)

      // Removing clears lookup
      expect(syncCustomAcpAgents([])).toBe(true)
      expect(customAcpLaunchSpecFor('custom-vibe')).toBeNull()
      expect(acpLaunchSpecFor('custom-vibe')).toBeNull()
      expect(notifications).toHaveLength(2)
    } finally {
      unsubscribe()
    }
  })

  it('prevents StructuredAgentRegistry dynamic mutations from overwriting built-ins', () => {
    const builtInSpec = acpLaunchSpecFor('opencode')!
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(builtInSpec), adapter: noopAdapter }
    ])

    syncCustomAcpAgents([
      {
        id: 'custom-vibe',
        name: 'Mistral Vibe',
        command: 'vibe-acp',
        args: [],
        permissionModes: { ask: 'default', 'full-access': 'bypass' }
      }
    ])
    const customSpec = customAcpLaunchSpecFor('custom-vibe')!
    const customDef = acpStructuredAgentDefinition(customSpec)
    registry.setDynamic({ definition: customDef, adapter: noopAdapter })
    expect(registry.definition('custom-vibe')?.displayName).toBe('Mistral Vibe')
    expect(registry.definition('custom-vibe')?.permissionModes).toEqual(['ask', 'full-access'])

    expect(() =>
      registry.setDynamic({
        definition: acpStructuredAgentDefinition(builtInSpec),
        adapter: noopAdapter
      })
    ).toThrow(/built in/)
    expect(registry.deleteDynamic('opencode')).toBe(false)
    expect(registry.deleteDynamic('custom-vibe')).toBe(true)
    expect(registry.definition('custom-vibe')).toBeNull()
  })
})
