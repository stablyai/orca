import { describe, expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBotAgentSetupEdit } from './automation-bot-create'
import { automationItemFlag } from './automation-item-link'

describe('automationItemFlag', () => {
  it('rejects a blank --item flag before calling the host', async () => {
    const call = vi.fn()
    await expect(
      automationItemFlag({ call }, new Map<string, string | boolean>([['item', '']]), 'bot-1')
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing value for --item' })
    expect(call).not.toHaveBeenCalled()
  })
})

describe('getBotAgentSetupEdit', () => {
  it('returns undefined when no agent setup flags are passed', () => {
    expect(getBotAgentSetupEdit(new Map())).toBeUndefined()
  })

  it.each([
    ['agent', ''],
    ['agent', '   '],
    ['model', ''],
    ['model', '   '],
    ['effort', ''],
    ['effort', '   ']
  ])('rejects a blank --%s flag (%j)', (flag, value) => {
    const flags = new Map<string, string | boolean>([[flag, value]])
    expect(() => getBotAgentSetupEdit(flags)).toThrow(RuntimeClientError)
    expect(() => getBotAgentSetupEdit(flags)).toThrow(`Missing value for --${flag}`)
  })

  it('rejects --agent bot paired with a blank --model or --effort', () => {
    const withBlankModel = new Map<string, string | boolean>([
      ['agent', 'bot'],
      ['model', '']
    ])
    const withBlankEffort = new Map<string, string | boolean>([
      ['agent', 'bot'],
      ['effort', '   ']
    ])
    expect(() => getBotAgentSetupEdit(withBlankModel)).toThrow('Missing value for --model')
    expect(() => getBotAgentSetupEdit(withBlankEffort)).toThrow('Missing value for --effort')
  })

  it('returns a clear edit for --agent bot when model and effort are omitted', () => {
    expect(getBotAgentSetupEdit(new Map([['agent', 'bot']]))).toEqual({ kind: 'clear' })
  })

  it('keeps trimmed --agent, --model, and --effort values', () => {
    const flags = new Map<string, string | boolean>([
      ['agent', ' codex '],
      ['model', ' gpt-5.4 '],
      ['effort', ' high ']
    ])
    expect(getBotAgentSetupEdit(flags)).toEqual({
      kind: 'set',
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    })
  })
})
