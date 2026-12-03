import { afterEach, describe, expect, it } from 'vitest'
import {
  forgetKnownSecretValuesForTest,
  rememberKnownSecretValue
} from '../../shared/observability/known-secret-values'
import { redactBotToolText } from './bot-tool-redaction'

afterEach(() => forgetKnownSecretValuesForTest())

describe('redactBotToolText', () => {
  it('scrubs an API key Orca put into the bot run’s env from its tool output', () => {
    const key = 'sk-bot-env-value-7781'
    expect(redactBotToolText(`got ${key}`, [])).toBe(`got ${key}`)
    rememberKnownSecretValue(key)
    expect(redactBotToolText(`got ${key}`, [])).not.toContain(key)
  })
})
