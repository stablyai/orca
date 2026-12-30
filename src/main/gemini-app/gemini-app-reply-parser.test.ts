import { describe, expect, it } from 'vitest'
import { GeminiAppReplyFormatError, parseGeminiAppReply } from './gemini-app-reply-parser'

describe('parseGeminiAppReply', () => {
  it('keeps a finished answer when the end marker is glued to the last line', () => {
    expect(parseGeminiAppReply(['ORCA-BEGIN-tag\nconst x = 1;ORCA-END-tag'], 'tag')).toEqual({
      kind: 'reply',
      text: 'const x = 1;'
    })
  })

  it('retries only a recognized generic Gemini failure', () => {
    expect(parseGeminiAppReply(['Something went wrong. Try again later.'], 'tag')).toMatchObject({
      kind: 'generic-failure'
    })
  })

  it('rejects ambiguous or empty framed answers', () => {
    expect(() => parseGeminiAppReply(['ORCA-BEGIN-tag\nORCA-END-tag'], 'tag')).toThrow(
      GeminiAppReplyFormatError
    )
    expect(() =>
      parseGeminiAppReply(['ORCA-BEGIN-tag\nanswer ORCA-END-tag trailing'], 'tag')
    ).toThrow(GeminiAppReplyFormatError)
  })
})
