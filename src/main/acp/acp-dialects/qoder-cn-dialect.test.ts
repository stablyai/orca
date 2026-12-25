import { describe, expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import { QODER_CN_LAUNCH_SPEC } from '../../qoder-cn/qoder-cn-acp-launch-spec'

describe('Qoder CN model selection', () => {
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

  it('resolves legacy display names to the model keys listed by ACP', async () => {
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

  it('maps legacy display names to ACP keys for resting chats while keeping keys and ambiguous names unchanged', () => {
    const listed = [
      { id: 'auto', label: 'Auto (default)', isDefault: true, efforts: [] },
      { id: 'minimax-m4', label: 'MiniMax-M4', isDefault: false, efforts: [] }
    ]
    const resolve = QODER_CN_LAUNCH_SPEC.dialect.listedSelection!

    expect(resolve({ model: 'MiniMax-M4', effort: 'high' }, listed)).toEqual({
      model: 'minimax-m4',
      effort: 'high'
    })
    expect(resolve({ model: 'Auto' }, listed)).toEqual({ model: 'auto' })
    expect(resolve({ model: 'minimax-m4' }, listed)).toBeNull()
    expect(
      resolve({ model: 'MiniMax-M4' }, [
        ...listed,
        { id: 'byok-minimax', label: 'MiniMax-M4', isDefault: false, efforts: [] }
      ])
    ).toBeNull()
  })
})
