import { describe, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { RuntimeClientError } from '../runtime/connection/types'
import { automationItemFlag, automationItemRefusal } from './automation-item-link'

describe('automations create --item', () => {
  it('takes only the bot’s own open item', () => {
    expect(automationItemRefusal(makeTestBotItem(7), 'bot-a')).toBeNull()
    expect(automationItemRefusal(makeTestBotItem(7), 'bot-b')).toMatch(/another bot/)
    expect(automationItemRefusal(makeTestBotItem(7, { status: 'done' }), 'bot-a')).toMatch(/closed/)
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])('rejects blank --item (%s) before any RPC call', async (_label, value) => {
    const call = vi.fn()
    await expect(
      automationItemFlag({ call }, new Map([['item', value]]), 'bot-a')
    ).rejects.toThrowError(new RuntimeClientError('invalid_argument', 'Missing value for --item'))
    expect(call).not.toHaveBeenCalled()
  })

  it('returns undefined when --item is omitted', async () => {
    const call = vi.fn()
    await expect(automationItemFlag({ call }, new Map(), 'bot-a')).resolves.toBeUndefined()
    expect(call).not.toHaveBeenCalled()
  })
})
