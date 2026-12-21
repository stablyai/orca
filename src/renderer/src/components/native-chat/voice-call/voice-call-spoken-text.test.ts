import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  stripMarkdownForSpeech,
  trimForSpeech,
  voiceCallChatLanguage,
  voiceCallReplyText
} from './voice-call-spoken-text'
import { voiceCallTurnEnded } from './voice-call-turn'
import { detectSpokenLanguage } from './voice-call-language'

function message(id: string, role: 'user' | 'assistant', ...texts: string[]): NativeChatMessage {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The reply reads only id, role and text blocks.
  return {
    id,
    role,
    timestamp: null,
    blocks: texts.map((text) => ({ type: 'text', text }))
  } as unknown as NativeChatMessage
}

describe('stripMarkdownForSpeech', () => {
  it('reads markdown as plain sentences', () => {
    const markdown = [
      '## Deploy status',
      '',
      'The **build** passed, see [the run](https://ci.example/1) and `pnpm test`.',
      '',
      '```ts',
      'const secret = 1',
      '```',
      '- first item',
      '1. second item',
      '> quoted',
      '---',
      '| Name | State |',
      '| --- | --- |',
      '| api | up |',
      'Visit https://example.com now'
    ].join('\n')
    expect(stripMarkdownForSpeech(markdown)).toBe(
      'Deploy status. The build passed, see the run and pnpm test. first item. second item. quoted. Name, State. api, up. Visit now.'
    )
  })
})

describe('trimForSpeech', () => {
  it('cuts at the last sentence that fits', () => {
    const text = `${'a'.repeat(40)}. ${'b'.repeat(40)}. ${'c'.repeat(40)}.`
    expect(trimForSpeech(text, 90)).toBe(`${'a'.repeat(40)}. ${'b'.repeat(40)}.`)
  })

  it('falls back to a word boundary when no sentence ends early enough', () => {
    expect(trimForSpeech('one two three four five six', 12)).toBe('one two…')
  })
})

describe('voiceCallReplyText', () => {
  it('speaks only the turn that answers the sent message', () => {
    const messages = [
      message('a0', 'assistant', 'Earlier turn, still streaming when the caller spoke.'),
      message('sent', 'user', 'What changed?'),
      message('a1', 'assistant', 'The **tests** pass.', ''),
      message('a2', 'assistant', 'Shipped.'),
      message('u2', 'user', 'Typed meanwhile'),
      message('a3', 'assistant', 'Answer to the typed message.')
    ]
    expect(voiceCallReplyText(messages, 'sent')).toBe('The tests pass. Shipped.')
    expect(voiceCallReplyText(messages, 'not-delivered-yet')).toBe('')
  })
})

describe('voiceCallChatLanguage', () => {
  it('reads the language of the recent conversation when a greeting is too short to tell', () => {
    const messages = [
      message('u1', 'user', 'Peux-tu vérifier que les tests passent pour la version ?'),
      message('a1', 'assistant', 'Oui, je regarde et je vous dis si le déploiement est prêt.')
    ]
    expect(detectSpokenLanguage("Test d'appel")).toBeNull()
    expect(voiceCallChatLanguage(messages)).toBe('fr')
  })
})

describe('voiceCallTurnEnded', () => {
  it('waits for speech, then for a pause', () => {
    expect(voiceCallTurnEnded({ speechStartedAt: null, lastSpeechAt: 0, now: 9000 })).toBe(false)
    expect(voiceCallTurnEnded({ speechStartedAt: 2000, lastSpeechAt: 2000, now: 3000 })).toBe(false)
    expect(voiceCallTurnEnded({ speechStartedAt: 2000, lastSpeechAt: 2000, now: 3300 })).toBe(true)
    // Speech with no pause goes out a minute after it began.
    expect(voiceCallTurnEnded({ speechStartedAt: 2000, lastSpeechAt: 61_999, now: 62_000 })).toBe(
      true
    )
  })

  it('does not count silence before the first word toward the longest turn', () => {
    // Quiet for a minute, then the caller starts talking: the new sentence is not cut off.
    expect(voiceCallTurnEnded({ speechStartedAt: 62_000, lastSpeechAt: 62_000, now: 62_000 })).toBe(
      false
    )
    expect(voiceCallTurnEnded({ speechStartedAt: 62_000, lastSpeechAt: 63_000, now: 63_100 })).toBe(
      false
    )
  })
})

describe('detectSpokenLanguage', () => {
  it('names the language a reply is written in, or null when unclear', () => {
    expect(detectSpokenLanguage('Le déploiement est terminé et les tests passent pour vous.')).toBe(
      'fr'
    )
    expect(detectSpokenLanguage('The deploy is done and the tests pass.')).toBe('en')
    expect(detectSpokenLanguage('OK')).toBeNull()
  })
})
