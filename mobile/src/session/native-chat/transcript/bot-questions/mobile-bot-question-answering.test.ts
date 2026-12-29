import { expect, it } from 'vitest'
import { goesToMobileChat } from './mobile-bot-question-answering'

it("never takes a command, a goal or a held message as a question's answer", () => {
  const held = { id: 'q', images: [], files: [], skills: [], skillOrigin: null }
  expect(goesToMobileChat('/compact', { queued: held }, 'claude')).toBe(true)
  expect(goesToMobileChat('/clear', undefined, 'claude')).toBe(true)
  expect(goesToMobileChat('/clear', undefined, null)).toBe(true)
  expect(goesToMobileChat('/plan', undefined, 'claude')).toBe(true)
  expect(goesToMobileChat('/goal ship it', undefined, 'claude')).toBe(true)
  expect(goesToMobileChat('Ship it', { goal: true }, 'claude')).toBe(true)
  expect(
    goesToMobileChat(
      'Expand option two',
      { originalReplyDraft: 'Expand option two', replySourceMessageId: 'message-1' },
      'claude'
    )
  ).toBe(true)
  expect(
    goesToMobileChat(
      '> Earlier\n\nExpand option two',
      { replySourceMessageId: 'message-1' },
      'claude'
    )
  ).toBe(true)

  expect(goesToMobileChat('Ship it', undefined, 'claude')).toBe(false)
  expect(goesToMobileChat('/plan', undefined, 'claude', [{ name: 'plan' }])).toBe(false)
  expect(goesToMobileChat('/tmp', undefined, 'claude')).toBe(false)
  expect(goesToMobileChat('/tmp/notes.md', undefined, 'claude')).toBe(false)
  expect(goesToMobileChat('/review this', undefined, 'claude')).toBe(false)
})
