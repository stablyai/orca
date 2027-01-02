import { describe, expect, it } from 'vitest'
import {
  DSH_ACP_DIALECT,
  dshListedModelSelection,
  resolveDshUnlistedChatModel
} from './dsh-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpAgentError } from '../transport/acp-errors'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'

const GROUPED_MODEL_OPTION = {
  id: 'model',
  name: 'Model',
  category: 'model' as const,
  type: 'select' as const,
  currentValue: '["deepseek-official","deepseek-v4-flash"]',
  options: [
    {
      group: 'deepseek-official',
      name: 'DeepSeek',
      options: [
        { value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' },
        { value: '["deepseek-official","deepseek-v4-pro"]', name: 'deepseek-v4-pro' }
      ]
    },
    {
      group: 'openrouter',
      name: 'OpenRouter',
      options: [{ value: '["openrouter","deepseek-v4-flash"]', name: 'deepseek-v4-flash' }]
    }
  ]
}

describe('DSH_ACP_DIALECT', () => {
  it('applies model before reasoning_effort, rejects unsupported effort for the chosen model, and restores on resume', async () => {
    const spec = acpLaunchSpecFor('dsh')!
    const flash = '["deepseek-official","deepseek-v4-flash"]'
    const pro = '["deepseek-official","deepseek-v4-pro"]'
    const effortFor = (model: string, current: string): SessionConfigOption => ({
      id: 'reasoning_effort',
      name: 'Reasoning effort',
      category: 'thought_level',
      type: 'select',
      currentValue: current,
      options:
        model === pro
          ? [
              { value: '', name: 'Provider default' },
              { value: 'low', name: 'Low' },
              { value: 'max', name: 'Max' }
            ]
          : [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' }
            ]
    })
    const makeConfig = (model: string, effort: string): SessionConfigOption[] => [
      { ...GROUPED_MODEL_OPTION, currentValue: model },
      effortFor(model, effort)
    ]

    let serverModel = flash
    let serverEffort = 'low'
    const writes: [string, string][] = []
    const options = new AcpStructuredOptions(DSH_ACP_DIALECT)
    options.adoptSession({ configOptions: makeConfig(serverModel, serverEffort) }, 'new')
    const connection = {
      setConfigOption: async (configId: string, value: string) => {
        writes.push([configId, value])
        if (configId === 'model') {
          serverModel = value
          serverEffort = value === pro ? '' : 'low'
        } else if (configId === 'reasoning_effort') {
          serverEffort = value
        }
        return { configOptions: makeConfig(serverModel, serverEffort) }
      },
      setModel: async () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option write/apply reads only spec, options, and connection.
    const session = { spec, options, connection } as unknown as AcpStructuredSession
    const setOption = (key: string, value: string) =>
      applyAcpSessionOption(session, { key, value }, { agent: 'dsh', timeoutMs: 5_000 })

    // Switching to pro updates reasoning_effort choices to ['', 'low', 'max'], so max succeeds in order.
    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'deepseek-official/deepseek-v4-pro', effort: 'max' },
        setOption,
        () => true
      )
    ).resolves.toBe(true)
    expect(writes).toEqual([
      ['model', pro],
      ['reasoning_effort', 'max']
    ])

    // Effort not offered by pro is refused before sending the turn.
    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'deepseek-official/deepseek-v4-pro', effort: 'high' },
        setOption,
        () => true
      )
    ).rejects.toBeInstanceOf(AgentSessionOptionRejectedError)

    // Resuming into a session that fell back to flash/low re-applies pro and default ('').
    writes.length = 0
    serverModel = flash
    serverEffort = 'low'
    options.adoptSession({ configOptions: makeConfig(serverModel, serverEffort) }, 'loaded')
    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'deepseek-official/deepseek-v4-pro', effort: 'default' },
        setOption,
        () => true
      )
    ).resolves.toBe(true)
    expect(writes).toEqual([['model', pro]])
  })

  it('classifies real DSH ACP errors for auth, cwd mismatch, active session, and unknown session', () => {
    const noKey = new AcpAgentError(
      -32603,
      'Internal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"'
    )
    expect(DSH_ACP_DIALECT.authenticationRequired?.(noKey)).toBe(true)
    expect(DSH_ACP_DIALECT.promptErrorDetail?.(noKey)).toBe(
      'llm-deepseek: no API key for provider route "deepseek-official"'
    )

    const wrongCwd = new AcpAgentError(-32602, 'Invalid params: session cwd does not match: /other')
    expect(DSH_ACP_DIALECT.sessionInOtherFolder?.(wrongCwd, 's1', '/other')).toBe(true)

    const active = new AcpAgentError(-32602, 'Invalid params: session is already active: s1')
    expect(DSH_ACP_DIALECT.reopenRefusedKeepSession?.(active)).toBe(true)

    const lost = new AcpAgentError(-32602, 'Invalid params: unknown session: s1')
    expect(DSH_ACP_DIALECT.sessionLost?.(lost, 's1')).toBe(true)
  })

  it('names the MCP server only when it is why the start was rejected', () => {
    const failedMcp = new AcpAgentError(-32603, 'Internal error', {
      details: 'mcp-client(feishu-docs): initial connection or tool synchronization failed'
    })
    expect(DSH_ACP_DIALECT.startupMcpServerFailure?.(failedMcp)).toBe('feishu-docs')
    const noKey = new AcpAgentError(-32603, 'Internal error: no API key for provider route')
    expect(DSH_ACP_DIALECT.startupMcpServerFailure?.(noKey)).toBeUndefined()
    const unnamed = new AcpAgentError(-32603, 'Internal error', {
      details: 'mcp-client(): initial connection or tool synchronization failed'
    })
    expect(DSH_ACP_DIALECT.startupMcpServerFailure?.(unnamed)).toBeUndefined()
    const restartHost = new AcpAgentError(-32603, 'Internal error', {
      details:
        'mcp-client(feishu-docs): previous connection cleanup is incomplete; restart the Host'
    })
    expect(DSH_ACP_DIALECT.startupMcpServerFailure?.(restartHost)).toBeUndefined()
  })

  it('joins a running dsh turn through the shared session-steering extension', () => {
    expect(DSH_ACP_DIALECT.sessionSteering).toBe(ACP_EXTENSION_SESSION_STEERING)
    const steering = DSH_ACP_DIALECT.sessionSteering
    expect(steering?.supported({ protocolVersion: 1, _meta: { steering: { supported: true } } })).toBe(true)
    expect(steering?.supported({ protocolVersion: 1, _meta: { steering: { supported: false } } })).toBe(false)
    expect(steering?.supported({ protocolVersion: 1 })).toBe(false)
  })
})
