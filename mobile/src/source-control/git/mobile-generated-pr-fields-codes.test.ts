import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { textGenerationFailure } from '../../../../src/shared/text-generation/text-generation-failure-copy'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { textGenerationErrorText } from '../commits/text-generation-failure-copy'
import { generateMobilePrFields } from '../review/creation/mobile-pr-create-draft'

// Why a holder: vi.mock is hoisted above this module's imports, so the catalog loads after them.
const zhHant = vi.hoisted((): Record<string, unknown> => ({}))

vi.mock('../../i18n/mobile-i18n', async (importOriginal) => ({
  ...(await importOriginal<object>()),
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

function computerAnswering(result: unknown): UnvalidatedRpcRequestPort {
  return {
    sendRequest: async (method) => ({ id: method, ok: true, result, _meta: { runtimeId: 'r1' } })
  }
}

const FIELDS = { base: 'main', title: '', body: '', draft: false, provider: 'github' }

describe('generated pull request fields failure codes', () => {
  it('keeps the code a computer sends and words it in the phone language', async () => {
    const failure = textGenerationFailure('agentAccountPrepareFailed')
    const result = await generateMobilePrFields(
      computerAnswering({ success: false, ...failure }),
      'wt-1',
      FIELDS
    )
    expect(result).toEqual({ success: false, ...failure })
    expect(result.success ? null : textGenerationErrorText(result)).toBe(
      '無法準備所選代理程式帳戶來產生提交訊息。'
    )
  })

  it('reads an older host or malformed codes as the host English', async () => {
    const error = 'Failed to prepare the selected agent account for commit message generation.'
    for (const reply of [
      { success: false, error },
      { success: false, error, errorCode: 4, errorParams: { agent: [] }, errorDetail: {} }
    ]) {
      const result = await generateMobilePrFields(computerAnswering(reply), 'wt-1', FIELDS)
      expect(result).toEqual({ success: false, error })
      expect(result.success ? null : textGenerationErrorText(result)).toBe(error)
    }
  })

  it('keeps numeric params and the verbatim CLI detail', async () => {
    const failure = textGenerationFailure('cliFailedWithDetail', {
      label: 'Codex',
      exitCode: 2,
      detail: 'boom'
    })
    const result = await generateMobilePrFields(
      computerAnswering({ success: false, ...failure }),
      'wt-1',
      FIELDS
    )
    expect(result).toEqual({ success: false, ...failure })
  })
})
