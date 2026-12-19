import { expect, it } from 'vitest'
import { chatListLacksPick, planChatOptionWrites } from './chat-model-plan'

const levels = (...values: string[]) => values.map((value) => ({ value, label: value }))

const chat = {
  models: [
    { id: '', label: 'Model not reported', isDefault: false, efforts: [] },
    {
      id: 'claude-opus-5-5',
      label: 'Opus',
      isDefault: true,
      efforts: levels('low', 'medium', 'high', 'xhigh')
    },
    { id: 'claude-sonnet-5-5', label: 'Sonnet', isDefault: false, efforts: levels('low', 'high') }
  ],
  current: { model: 'claude-opus-5-5', effort: 'xhigh' }
}

it('writes only the picks given, and never keeps an effort the new model lacks', () => {
  expect(planChatOptionWrites(chat, { effort: 'high' })).toEqual([{ key: 'effort', value: 'high' }])
  expect(planChatOptionWrites(chat, { model: 'claude-sonnet-5-5', effort: 'high' })).toEqual([
    { key: 'model', value: 'claude-sonnet-5-5' },
    { key: 'effort', value: 'high' }
  ])
  expect(planChatOptionWrites(chat, { model: 'claude-opus-5-5', effort: 'xhigh' })).toEqual([])
  expect(() => planChatOptionWrites(chat, { model: 'claude-sonnet-5-5' })).toThrow(
    "This chat's effort xhigh is not offered for model claude-sonnet-5-5. Pass --effort with one of: low, high."
  )
  expect(() => planChatOptionWrites(chat, { effort: 'max' })).toThrow(
    'Effort max is not offered for model claude-opus-5-5. Choose one of: low, medium, high, xhigh.'
  )
  expect(() => planChatOptionWrites(chat, { model: 'sonnet' })).toThrow(
    'Model sonnet is not offered in this chat. Choose one of: claude-opus-5-5, claude-sonnet-5-5.'
  )
})

it("checks a model or effort the chat hasn't listed against its agent's listing", () => {
  const partial = {
    models: [
      {
        id: 'claude-opus-5-5',
        label: 'Opus',
        isDefault: true,
        efforts: [],
        effortsKnown: false as const
      }
    ],
    current: { model: 'claude-opus-5-5' }
  }
  const listing = chat.models.slice(1)
  expect(chatListLacksPick(chat, { effort: 'high' })).toBe(false)
  expect(chatListLacksPick(partial, { effort: 'xhigh' })).toBe(true)
  expect(chatListLacksPick(chat, { model: 'claude-haiku-5-5' })).toBe(true)
  expect(() => planChatOptionWrites(partial, { effort: 'xhigh' })).toThrow(
    "Orca hasn't listed model claude-opus-5-5's effort levels yet."
  )
  expect(planChatOptionWrites(partial, { effort: 'xhigh' }, listing)).toEqual([
    { key: 'effort', value: 'xhigh' }
  ])
  expect(
    planChatOptionWrites(partial, { model: 'claude-sonnet-5-5', effort: 'low' }, listing)
  ).toEqual([
    { key: 'model', value: 'claude-sonnet-5-5' },
    { key: 'effort', value: 'low' }
  ])
  expect(() => planChatOptionWrites(partial, { effort: 'max' }, listing)).toThrow(
    'Effort max is not offered for model claude-opus-5-5. Choose one of: low, medium, high, xhigh.'
  )
})
