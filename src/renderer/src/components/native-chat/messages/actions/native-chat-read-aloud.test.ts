import { describe, expect, it } from 'vitest'
import {
  detectSpeechLanguage,
  pickVoiceForLanguage,
  prepareReadAloudText
} from './native-chat-read-aloud'

describe('detectSpeechLanguage', () => {
  it('picks Korean for Hangul text', () => {
    expect(detectSpeechLanguage('안녕하세요, 오늘 날씨가 좋네요.')).toBe('ko-KR')
  })

  it('keeps Korean when the reply mixes in English words', () => {
    expect(detectSpeechLanguage('이 PR은 native chat에 Read Aloud 버튼을 추가합니다.')).toBe(
      'ko-KR'
    )
  })

  it('picks English for Latin text', () => {
    expect(detectSpeechLanguage('Here is the fix for the button.')).toBe('en-US')
  })

  it('picks Japanese when kana is present, even with many kanji', () => {
    expect(detectSpeechLanguage('日本語の文章です。漢字も多いです。')).toBe('ja-JP')
  })

  it('picks Chinese for Han text without kana', () => {
    expect(detectSpeechLanguage('这是一段中文回复。')).toBe('zh-CN')
  })

  it('falls back to English for empty or symbol-only text', () => {
    expect(detectSpeechLanguage('')).toBe('en-US')
    expect(detectSpeechLanguage('12345 ...')).toBe('en-US')
  })
})

describe('prepareReadAloudText', () => {
  it('drops fenced code blocks and returns empty for code-only replies', () => {
    expect(prepareReadAloudText('```ts\nconst x = 1\n```')).toBe('')
  })

  it('keeps link labels and inline code, drops images and tags', () => {
    expect(
      prepareReadAloudText(
        'See [the docs](https://example.com) and run `pnpm test` ![shot](a.png) <b>now</b>.'
      )
    ).toBe('See the docs and run pnpm test now .')
  })

  it('strips headings, list markers, quotes and emphasis', () => {
    expect(prepareReadAloudText('## Title\n- **bold** item\n> quoted _text_\n1. first')).toBe(
      'Title bold item quoted text first'
    )
  })

  it('flattens table rows into words', () => {
    expect(prepareReadAloudText('| Name | Value |\n| --- | --- |\n| a | b |')).toBe(
      'Name Value a b'
    )
  })

  it('keeps underscores inside identifiers', () => {
    expect(prepareReadAloudText('call my_func_name today')).toBe('call my_func_name today')
  })
})

describe('pickVoiceForLanguage', () => {
  const voices = [
    { lang: 'en-US', name: 'English US', default: true },
    { lang: 'ko-KR', name: 'Korean A' },
    { lang: 'ko-KR', name: 'Korean B', default: true },
    { lang: 'ja-JP', name: 'Japanese' }
  ]

  it('prefers the default exact-language voice', () => {
    expect(pickVoiceForLanguage(voices, 'ko-KR')?.name).toBe('Korean B')
  })

  it('matches case and underscore variants of the language tag', () => {
    expect(pickVoiceForLanguage(voices, 'JA_jp')?.name).toBe('Japanese')
  })

  it('falls back to the same primary language on another region', () => {
    expect(pickVoiceForLanguage([{ lang: 'en-GB', name: 'English UK' }], 'en-US')?.name).toBe(
      'English UK'
    )
  })

  it('returns undefined when no voice speaks the language', () => {
    expect(pickVoiceForLanguage(voices, 'fr-FR')).toBeUndefined()
  })
})
