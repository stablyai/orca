import { expect, test } from 'vitest'
import { appendReturnedDraftText } from '../native-chat/input/drafts/returned-draft-text'
import { hasLiveVoiceModelMismatch, voiceDraftText } from './live-voice'

test('missing identity is neutral and explicit model changes stop voice', () => {
  expect(
    hasLiveVoiceModelMismatch('{"type":"session.started","session":{"model":"gpt-live-1.2"}}')
  ).toBe(false)
  expect(hasLiveVoiceModelMismatch('{"type":"session.updated","session":{}}')).toBe(false)
  expect(hasLiveVoiceModelMismatch('{"type":"session.created","session":{"model":null}}')).toBe(
    false
  )
  expect(
    hasLiveVoiceModelMismatch('{"type":"session.updated","session":{"model":"gpt-live-1.2-codex"}}')
  ).toBe(true)
  expect(
    hasLiveVoiceModelMismatch('{"type":"session.started","session":{"model":"gpt-live-1.1"}}')
  ).toBe(true)
})

test('handoff preserves a typed draft and excludes assistant speech', () => {
  const draft = 'Review first'
  expect(voiceDraftText({ role: 'assistant', text: 'Do this now' })).toBeNull()
  expect(voiceDraftText({ role: 'user', text: '  ' })).toBeNull()
  const selected = voiceDraftText({ role: 'user', text: 'Summarize the changes' })
  expect(
    appendReturnedDraftText(draft, selected ?? '', { preserveConversationCommands: true })
  ).toBe('Review first\n\nSummarize the changes')
})
