import { expect, it } from 'vitest'
import { goesToMobileChat } from './mobile-bot-question-answering'

it("never takes a command, a goal or a held message as a question's answer", () => {
  const held = { id: 'q', images: [], files: [], skills: [], skillOrigin: null }
  expect(goesToMobileChat('/compact', { queued: held }, [])).toBe(true)
  expect(goesToMobileChat('/clear', undefined, [])).toBe(true)
  expect(goesToMobileChat('Ship it', { goal: true }, [])).toBe(true)

  expect(goesToMobileChat('Ship it', undefined, [])).toBe(false)
  expect(goesToMobileChat('/tmp/notes.md', undefined, [])).toBe(false)
  expect(goesToMobileChat('/review this', undefined, [{ name: 'review' }])).toBe(false)
})
