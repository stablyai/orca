import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { HOST_COPY } from '../../../../src/shared/host-copy/host-copy'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { translate } from '../../i18n/mobile-i18n'
import { commitMobileHostedReviewStagedChanges } from '../review/creation/mobile-hosted-review-git-preparation'
import { hostedReviewCreateFailureText } from '../review/creation/hosted-review-create-failure-text'
import { hostedReviewCreateFailedSchema } from '../review/creation/hosted-review-reply-schema'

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

function computerAnswering(result: unknown): RpcClient {
  return {
    ...createFakeRpcClient(),
    sendRequest: async (method) => ({ id: method, ok: true, result, _meta: { runtimeId: 'r1' } })
  }
}

describe('phone git and hosted-review failure codes', () => {
  it('keeps the commit refusal code and words it in the phone language', async () => {
    const client = computerAnswering({
      success: false,
      error: HOST_COPY.gitAmInProgress,
      errorCode: 'gitAmInProgress'
    })
    await expect(commitMobileHostedReviewStagedChanges(client, 'wt', 'msg')).resolves.toEqual({
      ok: false,
      error: '請先完成或中止進行中的 git am，再提交。'
    })
  })

  it('shows the host English from an older host or with a malformed code', async () => {
    for (const result of [
      { success: false, error: HOST_COPY.gitAmInProgress },
      { success: false, error: HOST_COPY.gitAmInProgress, errorCode: 7 },
      { success: false, error: 'error: gpg failed to sign the data', errorCode: 'futureCode' }
    ]) {
      await expect(
        commitMobileHostedReviewStagedChanges(computerAnswering(result), 'wt', 'msg')
      ).resolves.toEqual({ ok: false, error: result.error })
    }
  })

  it('words the base-and-title reason and keeps the English without one', () => {
    const coded = hostedReviewCreateFailedSchema.parse({
      ok: false,
      error: 'Create MR failed: base branch and title are required.',
      reason: 'base_and_title_required'
    })
    expect(hostedReviewCreateFailureText(coded, 'gitlab', translate)).toBe(
      '建立 MR 失敗：必須提供基底分支和標題。'
    )
    const english = 'Create PR failed: base branch and title are required.'
    for (const reason of [undefined, 42, 'future_reason']) {
      const reply = hostedReviewCreateFailedSchema.parse({ ok: false, error: english, reason })
      expect(hostedReviewCreateFailureText(reply, 'github', translate)).toBe(english)
    }
  })
})
