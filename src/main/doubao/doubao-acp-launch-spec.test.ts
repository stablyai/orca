import { describe, expect, it } from 'vitest'
import {
  isNativeChatAgent,
  agentChatPermissionModes
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  agentSessionSignInCommand,
  agentSessionSetupFor
} from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { ALL_TUI_AGENTS } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  DOUBAO_LAUNCH_SPEC,
  doubaoInstallDirectories,
  parseDoubaoModelListing
} from './doubao-acp-launch-spec'

describe('parseDoubaoModelListing', () => {
  it('parses the trailing result JSON after [cli-chat] log lines', () => {
    const stdout = [
      '[cli-chat] {"level":"info","eventName":"cli_task_started"}',
      '[cli-chat] {"level":"info","eventName":"cli_device_ready"}',
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: {
          type: 'model_list',
          models: [
            {
              id: '9',
              name: 'Auto',
              is_default: true,
              efforts: ['low', 'medium', 'high'],
              default_effort: 'medium'
            },
            {
              id: 'seed-2-2-preview',
              name: '豆包 2.2 Turbo',
              is_default: false,
              efforts: ['low', 'medium', 'high'],
              default_effort: 'high'
            }
          ]
        }
      }),
      '[cli-chat] {"level":"info","eventName":"cli_task_finished"}'
    ].join('\n')

    expect(parseDoubaoModelListing(stdout)).toEqual([
      {
        id: '9',
        label: 'Auto',
        isDefault: true,
        efforts: [
          { value: 'low', label: 'low' },
          { value: 'medium', label: 'medium' },
          { value: 'high', label: 'high' }
        ],
        defaultEffort: 'medium'
      },
      {
        id: 'seed-2-2-preview',
        label: '豆包 2.2 Turbo',
        isDefault: false,
        efforts: [
          { value: 'low', label: 'low' },
          { value: 'medium', label: 'medium' },
          { value: 'high', label: 'high' }
        ],
        defaultEffort: 'high'
      }
    ])
  })

  it('returns empty when no model_list result line exists', () => {
    expect(parseDoubaoModelListing('[cli-chat] {"level":"info"}\nnot-json')).toEqual([])
  })
})

describe('DOUBAO_LAUNCH_SPEC registration', () => {
  it('registers doubao across ACP registry, runtime metadata, and TuiAgent catalogs', () => {
    expect(ALL_TUI_AGENTS).toContain('doubao')
    expect(acpLaunchSpecFor('doubao')).toBe(DOUBAO_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('doubao')
    expect(structuredAgentRuntimeMetadata('doubao')?.definition.agent).toBe('doubao')
    expect(isNativeChatAgent('doubao')).toBe(true)
    expect(agentChatPermissionModes('doubao')?.modes).toEqual(['ask', 'full-access'])
    expect(DOUBAO_LAUNCH_SPEC.clientInfo).toEqual({ name: 'orca', version: '1' })
    expect(DOUBAO_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp', 'serve'])
    expect(DOUBAO_LAUNCH_SPEC.args({ fullAccess: true, pluginDirs: [] })).toEqual([
      'acp',
      'serve',
      '-y'
    ])
    expect(doubaoInstallDirectories('/home/u', 'darwin')).toContain('/home/u/.local/bin')
    expect(agentSessionSetupFor('doubao')?.loginCommand).toEqual(['doubao', 'login'])
    expect(agentSessionSignInCommand('doubao', { remote: false })).toBe('doubao login')
  })
})
