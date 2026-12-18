import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { textGenerationFailure } from '../../../../shared/text-generation/text-generation-failure-copy'
import { chatNamingFailure } from '../../../../shared/text-generation/chat-naming-failure-copy'
import { nativeChatNamingErrorText } from '../../components/tab-bar/session-actions/native-chat-naming-failure-copy'
import { textGenerationErrorText } from './text-generation-error-copy'

// Why a holder: vi.mock is hoisted above this module's imports, so the catalog loads after them.
const zhHant = vi.hoisted((): Record<string, unknown> => ({}))

vi.mock('@/i18n/i18n', () => ({
  translate: (key: string, fallback: string, options?: Record<string, unknown>) => {
    const value = key
      .split('.')
      .reduce<unknown>((node, part) => Reflect.get(Object(node), part), zhHant)
    return (typeof value === 'string' ? value : fallback).replace(
      /\{\{(\w+)\}\}/g,
      (_, name: string) => String(options?.[name])
    )
  }
}))

Object.assign(
  zhHant,
  JSON.parse(readFileSync(new URL('../../i18n/locales/zh-Hant.json', import.meta.url), 'utf8'))
)

describe('host text-generation and chat-name failure codes', () => {
  it('builds the English hosts sent before the codes', () => {
    expect(textGenerationFailure('agentAccountPrepareFailed').error).toBe(
      'Failed to prepare the selected agent account for commit message generation.'
    )
    expect(textGenerationFailure('branchNameEmptyAfterSanitization').error).toBe(
      'Generated branch name was empty after sanitization.'
    )
    expect(textGenerationFailure('dictationReturnedNoText', { agent: 'Claude Code' })).toEqual({
      error: 'Claude Code returned no text.',
      errorCode: 'dictationReturnedNoText',
      errorParams: { agent: 'Claude Code' }
    })
    expect(chatNamingFailure('chatNameEmptyAfterSanitization')).toEqual({
      error: 'Generated chat name was empty after sanitization.',
      errorCode: 'chatNameEmptyAfterSanitization'
    })
  })

  it('translates each code on the desktop', () => {
    expect(textGenerationErrorText(textGenerationFailure('agentAccountPrepareFailed'))).toBe(
      '無法準備所選代理程式帳戶來產生提交訊息。'
    )
    expect(textGenerationErrorText(textGenerationFailure('branchNameEmptyAfterSanitization'))).toBe(
      '產生的分支名稱在清理後為空白。'
    )
    expect(
      textGenerationErrorText(textGenerationFailure('dictationReturnedNoText', { agent: 'Codex' }))
    ).toBe('Codex 未傳回任何文字。')
    const naming = chatNamingFailure('chatNameEmptyAfterSanitization')
    expect(
      nativeChatNamingErrorText({
        message: naming.error,
        messageCode: naming.errorCode,
        failedAt: 1
      })
    ).toBe('產生的聊天名稱在清理後為空白。')
  })

  it('keeps the host English for an older host or a missing param', () => {
    const error = 'Codex returned no text.'
    expect(textGenerationErrorText({ error })).toBe(error)
    expect(textGenerationErrorText({ error, errorCode: 'dictationReturnedNoText' })).toBe(error)
    const message = 'Generated chat name was empty after sanitization.'
    expect(nativeChatNamingErrorText({ message, failedAt: 1 })).toBe(message)
    expect(nativeChatNamingErrorText({ message, messageCode: 'timedOut', failedAt: 1 })).toBe(
      message
    )
  })
})
