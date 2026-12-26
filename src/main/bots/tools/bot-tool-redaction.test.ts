import { afterEach, describe, expect, it } from 'vitest'
import {
  forgetKnownSecretValuesForTest,
  rememberKnownSecretValue
} from '../../../shared/observability/known-secret-values'
import type { BotToolServer } from '../../../shared/bot-tools'
import { redactBotToolText } from './bot-tool-redaction'

afterEach(() => forgetKnownSecretValuesForTest())

describe('redactBotToolText', () => {
  it('scrubs an API key Orca put into the bot run’s env from its tool output', () => {
    const key = 'sk-bot-env-value-7781'
    expect(redactBotToolText(`got ${key}`, [])).toBe(`got ${key}`)
    rememberKnownSecretValue(key)
    expect(redactBotToolText(`got ${key}`, [])).not.toContain(key)
  })

  it('scrubs URL-, form- and JSON-encoded copies of such a key', () => {
    const key = 'sk+bot/env=value 7781'
    rememberKnownSecretValue(key)
    const text = [
      encodeURIComponent(key),
      new URLSearchParams({ k: key }).toString(),
      JSON.stringify({ key })
    ].join(' ')
    expect(redactBotToolText(text, [])).toBe('[redacted] k=[redacted] {"key":"[redacted]"}')
  })

  it('leaves no part of two copies that overlap, of two values or of one', () => {
    const server: BotToolServer = {
      name: 'weather',
      command: 'weather-mcp',
      args: [],
      env: { FIRST: 'abcdef123456', SECOND: '123456ghijkl' }
    }
    expect(redactBotToolText('x abcdef123456ghijkl y', [server])).toBe('x [redacted] y')
    rememberKnownSecretValue('A123456A')
    expect(redactBotToolText('x A123456A123456A y', [])).toBe('x [redacted] y')
  })
})
