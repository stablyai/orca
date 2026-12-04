import { describe, expect, it } from 'vitest'
import { DSH_ACP_DIALECT, resolveDshUnlistedChatModel } from './dsh-dialect'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpAgentError } from '../transport/acp-errors'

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

const EFFORT_OPTION_WITH_EMPTY_DEFAULT = {
  id: 'reasoning_effort',
  name: 'Reasoning effort',
  category: 'thought_level' as const,
  type: 'select' as const,
  currentValue: '',
  options: [
    { value: '', name: 'Provider default' },
    { value: 'low', name: 'Low' },
    { value: 'high', name: 'High' }
  ]
}

describe('DSH_ACP_DIALECT', () => {
  it('reversibly maps empty wire reasoning_effort to a nonempty Orca choice and disambiguates duplicate grouped models', () => {
    const options = new AcpStructuredOptions(DSH_ACP_DIALECT)
    options.adoptSession(
      { configOptions: [GROUPED_MODEL_OPTION, EFFORT_OPTION_WITH_EMPTY_DEFAULT] },
      'new'
    )

    const menu = options.read()
    expect(menu.current.effort).toBe('default')
    expect(options.reported().effort).toBe('default')
    expect(options.offersEffort('default')).toBe(true)
    expect(options.refusesEffort('extreme')).toBe(true)

    const currentModel = menu.models.find(
      (model) => model.id === '["deepseek-official","deepseek-v4-flash"]'
    )
    expect(currentModel?.label).toBe('deepseek-v4-flash (DeepSeek)')
    expect(currentModel?.efforts.map((choice) => choice.value)).toEqual(['default', 'low', 'high'])
    expect(
      menu.models.find((model) => model.id === '["deepseek-official","deepseek-v4-pro"]')?.label
    ).toBe('deepseek-v4-pro')
    expect(
      menu.models.find((model) => model.id === '["openrouter","deepseek-v4-flash"]')?.label
    ).toBe('deepseek-v4-flash (OpenRouter)')

    const writeDefault = options.write('effort', 'default')
    expect(writeDefault).toEqual({ method: 'config', configId: 'reasoning_effort', value: '' })
    expect(options.adoptSatisfiedWrite('effort', 'default', writeDefault!)).toBe(true)
    expect(options.write('effort', 'high')).toEqual({
      method: 'config',
      configId: 'reasoning_effort',
      value: 'high'
    })
  })

  it('resolves CLI provider/model and unique bare model ids to DSH JSON wire tuples', () => {
    const listed = [
      '["deepseek-official","deepseek-v4-flash"]',
      '["deepseek-official","deepseek-v4-pro"]',
      '["openrouter","deepseek-v4-flash"]'
    ]
    expect(resolveDshUnlistedChatModel('deepseek-official/deepseek-v4-flash', listed)).toEqual({
      model: '["deepseek-official","deepseek-v4-flash"]',
      fastMode: 'false',
      thinking: 'false'
    })
    expect(resolveDshUnlistedChatModel('deepseek-v4-pro', listed)).toEqual({
      model: '["deepseek-official","deepseek-v4-pro"]',
      fastMode: 'false',
      thinking: 'false'
    })
    // Ambiguous bare model name across two providers must not guess.
    expect(resolveDshUnlistedChatModel('deepseek-v4-flash', listed)).toBeNull()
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
})
