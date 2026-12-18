import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { resolveAcpPermissionModeSpec } from '../acp/launch/acp-launch-permission-modes'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import {
  DOUBAO_ACP_DIALECT,
  resolveDoubaoUnlistedChatModel
} from '../acp/acp-dialects/doubao-dialect'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  agentChatPermissionModes,
  isNativeChatAgent
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { usesModelSpecificAcpEfforts } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { DOUBAO_LAUNCH_SPEC } from './doubao-acp-launch-spec'

describe('DOUBAO_LAUNCH_SPEC and DOUBAO_ACP_DIALECT', () => {
  it('registers doubao as a structured ACP chat agent with Ask/Auto/Full access and model-specific efforts', () => {
    expect(acpLaunchSpecFor('doubao')).toBe(DOUBAO_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('doubao')
    expect(structuredAgentRuntimeMetadata('doubao')?.definition.agent).toBe('doubao')
    expect(isNativeChatAgent('doubao')).toBe(true)
    expect(usesModelSpecificAcpEfforts('doubao')).toBe(true)
    expect(agentChatPermissionModes('doubao')?.modes).toEqual(['ask', 'auto', 'full-access'])
  })

  it('tracks categoryless _permissions config options and gates them by CLI version', () => {
    const options = new AcpStructuredOptions(DOUBAO_ACP_DIALECT)
    options.adoptSession(
      {
        configOptions: [
          {
            type: 'select',
            id: '_permissions',
            name: 'Permissions',
            currentValue: 'ask_risky',
            options: [
              { value: 'ask_always', name: 'Always ask' },
              { value: 'ask_risky', name: 'Ask when risky' },
              { value: 'always_allow', name: 'Allow all' }
            ]
          }
        ]
      },
      'new'
    )

    expect(options.hasPermissionConfigOption()).toBe(true)
    expect(options.permissionConfigId()).toBe('_permissions')
    expect(options.reportedPermissionMode(DOUBAO_LAUNCH_SPEC.permissionModeConfig?.values)).toBe(
      'auto'
    )

    expect(
      resolveAcpPermissionModeSpec(DOUBAO_LAUNCH_SPEC, '2.40.2', 'auto', true).permissionModeConfig
        ?.values
    ).toEqual({
      ask: 'ask_always',
      auto: 'ask_risky',
      'full-access': 'always_allow'
    })
    expect(
      resolveAcpPermissionModeSpec(DOUBAO_LAUNCH_SPEC, '2.38.2', 'ask', true).permissionModeConfig
    ).toBeUndefined()
    expect(() => resolveAcpPermissionModeSpec(DOUBAO_LAUNCH_SPEC, '2.39.9', 'auto', true)).toThrow()

    options.adoptConfigOptions([
      {
        type: 'select',
        id: '_permissions',
        name: 'Permissions',
        currentValue: 'unknown_future_mode',
        options: []
      }
    ])
    expect(
      options.reportedPermissionMode(DOUBAO_LAUNCH_SPEC.permissionModeConfig?.values)
    ).toBeNull()
  })

  it('resolves unique Doubao display names to listed ACP model ids and ignores ambiguous labels', () => {
    const listed = [
      { id: '9878038274', label: 'Kimi K3.1 Pro 高速' },
      { id: '5', label: 'Doubao 2.1 Pro' },
      { id: 'dup-1', label: 'Duplicate' },
      { id: 'dup-2', label: 'Duplicate' }
    ]

    expect(resolveDoubaoUnlistedChatModel('Kimi K3.1 Pro 高速', listed)).toEqual({
      model: '9878038274',
      fastMode: 'false',
      thinking: 'false'
    })
    expect(resolveDoubaoUnlistedChatModel('9878038274', listed)).toBeNull()
    expect(resolveDoubaoUnlistedChatModel('Duplicate', listed)).toBeNull()
  })

  it('parses doubao model list --json into ACP model discovery rows with per-model efforts', () => {
    expect(DOUBAO_LAUNCH_SPEC.modelDiscovery.kind).toBe('command')
    if (DOUBAO_LAUNCH_SPEC.modelDiscovery.kind !== 'command') {
      return
    }
    const parsed = DOUBAO_LAUNCH_SPEC.modelDiscovery.parse(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: {
          type: 'model_list',
          models: [
            {
              id: '9878038274',
              name: 'Kimi K3.1 Pro 高速',
              is_default: true,
              efforts: ['low', 'high', 'max'],
              default_effort: 'high'
            },
            {
              id: '12259585282',
              name: 'Qwen 4 Max',
              is_default: false,
              efforts: ['low', 'high', 'xhigh'],
              default_effort: 'high'
            }
          ]
        }
      })
    )
    expect(parsed).toEqual([
      {
        id: '9878038274',
        label: 'Kimi K3.1 Pro 高速',
        isDefault: true,
        efforts: [
          { value: 'low', label: 'low' },
          { value: 'high', label: 'high' },
          { value: 'max', label: 'max' }
        ],
        declaredDefaultEffort: 'high'
      },
      {
        id: '12259585282',
        label: 'Qwen 4 Max',
        isDefault: false,
        efforts: [
          { value: 'low', label: 'low' },
          { value: 'high', label: 'high' },
          { value: 'xhigh', label: 'xhigh' }
        ],
        declaredDefaultEffort: 'high'
      }
    ])
  })
})
