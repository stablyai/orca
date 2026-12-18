import { describe, expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import {
  parseQoderCnModelListing,
  QODER_CN_LAUNCH_SPEC
} from '../../qoder-cn/qoder-cn-acp-launch-spec'

describe('QODER_CN_ACP_DIALECT model selection', () => {
  type Choice = { value: string; name: string }
  // qoder-cli's ACP model select: values are model keys, names are display names.
  const builtIn: Choice[] = [
    { value: 'auto', name: 'Auto (default)' },
    { value: 'minimax-m4', name: 'MiniMax-M4' }
  ]

  /** The `session/set_config_option` writes a send makes; qoder rejects values it does not list. */
  const sendTo = async (current: string, choices: Choice[], model: string): Promise<string[]> => {
    const options = new AcpStructuredOptions(QODER_CN_LAUNCH_SPEC.dialect)
    const select: SessionConfigOption = {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: current,
      options: choices
    }
    options.adoptSession({ configOptions: [select] }, 'new')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
    const session = { spec: QODER_CN_LAUNCH_SPEC, options } as AcpStructuredSession
    const sent: string[] = []
    await applyAcpMessageOptions(
      session,
      { model },
      async (key, value) => {
        const write = options.write(key, value)
        if (write?.method !== 'config' || !choices.some((c) => c.value === write.value)) {
          throw new Error(`Invalid value for config option ${key}: ${value}`)
        }
        sent.push(`${write.configId}=${write.value}`)
      },
      () => true
    )
    return sent
  }

  it('sends a model picked from `--list-models` as the key the chat server lists', async () => {
    // `--list-models` prints built-in models by display name only.
    const picks = parseQoderCnModelListing('MODEL\nAuto\nMiniMax-M4\n').map((model) => model.id)
    expect(picks).toEqual(['Auto', 'MiniMax-M4'])

    expect(await sendTo('auto', builtIn, 'MiniMax-M4')).toEqual(['model=minimax-m4'])
    expect(await sendTo('minimax-m4', builtIn, 'Auto')).toEqual(['model=auto'])
    expect(await sendTo('auto', builtIn, 'Auto')).toEqual([])
  })

  it('sends a listed key as is, even when another model has that name', async () => {
    const choices = [...builtIn, { value: 'MiniMax-M4', name: 'MiniMax-M4 (custom)' }]
    expect(await sendTo('auto', choices, 'MiniMax-M4')).toEqual(['model=MiniMax-M4'])
    expect(await sendTo('auto', choices, 'minimax-m4')).toEqual(['model=minimax-m4'])
  })

  it('leaves a name several listed models share, or that no model has, for qoder to refuse', async () => {
    const shared = [...builtIn, { value: 'byok-minimax', name: 'MiniMax-M4' }]
    await expect(sendTo('auto', shared, 'MiniMax-M4')).rejects.toThrow(
      'Invalid value for config option model: MiniMax-M4'
    )
    await expect(sendTo('auto', builtIn, 'gone-model')).rejects.toThrow(
      'Invalid value for config option model: gone-model'
    )
  })
})

describe('QODER_CN_ACP_DIALECT reasoning effort', () => {
  it('reads the CLI reasoning_effort select filed under category model as Orca efforts', () => {
    const options = new AcpStructuredOptions(QODER_CN_LAUNCH_SPEC.dialect)
    const modelSelect: SessionConfigOption = {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: 'dfmodel',
      options: [
        { value: 'auto', name: 'Auto (default)' },
        { value: 'dfmodel', name: 'DeepSeek-Flash' }
      ]
    }
    const effortSelect: SessionConfigOption = {
      type: 'select',
      id: 'reasoning_effort',
      name: 'Reasoning Effort',
      category: 'model',
      currentValue: 'high',
      options: [
        { value: 'high', name: 'High' },
        { value: 'max', name: 'Max' },
        { value: 'low', name: 'Low' },
        { value: 'none', name: 'None' }
      ]
    }
    options.adoptSession({ configOptions: [modelSelect, effortSelect] }, 'new')

    const menu = options.read()
    expect(menu.current.model).toBe('dfmodel')
    expect(menu.current.effort).toBe('high')
    expect(menu.current.confirmed).toContain('effort')
    expect(menu.models.find((row) => row.id === 'dfmodel')?.efforts).toEqual([
      { value: 'high', label: 'High' },
      { value: 'max', label: 'Max' },
      { value: 'low', label: 'Low' },
      { value: 'none', label: 'None' }
    ])
    expect(options.write('effort', 'max')).toEqual({
      method: 'config',
      configId: 'reasoning_effort',
      value: 'max'
    })
  })
})
