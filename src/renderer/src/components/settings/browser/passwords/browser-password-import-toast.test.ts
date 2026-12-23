import { afterEach, describe, expect, it, vi } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'

const toastError = vi.hoisted(() => vi.fn())
const toastSuccess = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess }
}))

import { toastBrowserPasswordImportResult } from './browser-password-import-toast'

describe('toastBrowserPasswordImportResult', () => {
  afterEach(async () => {
    toastError.mockReset()
    toastSuccess.mockReset()
    await setRendererUiLanguage('en')
  })

  it.each([
    ['too-large', 'The file is too large to import.', '檔案過大，無法匯入。'],
    ['malformed-csv', 'The CSV file is not valid.', 'CSV 檔案格式不正確。'],
    [
      'missing-columns',
      'The CSV file is missing required columns. It needs URL, username and password columns.',
      'CSV 檔案缺少必要欄位。請確認檔案包含網址、使用者名稱和密碼欄。'
    ],
    ['too-many-rows', 'The CSV file has too many rows.', 'CSV 檔案列數超出上限。']
  ])('maps CSV failure code %s to localized copy', async (code, expectedEn, expectedZhHant) => {
    toastBrowserPasswordImportResult({ ok: false, reason: 'failed', message: code })
    expect(toastError).toHaveBeenLastCalledWith('Could not import passwords', {
      description: expectedEn
    })

    await setRendererUiLanguage('zh-Hant')
    toastBrowserPasswordImportResult({ ok: false, reason: 'failed', message: code })
    expect(toastError).toHaveBeenLastCalledWith('無法匯入密碼', {
      description: expectedZhHant
    })
  })

  it('passes through non-code failure messages and ignores cancel', () => {
    toastBrowserPasswordImportResult({ ok: false, reason: 'failed', message: 'Keychain locked' })
    expect(toastError).toHaveBeenCalledWith('Could not import passwords', {
      description: 'Keychain locked'
    })
    toastError.mockReset()

    toastBrowserPasswordImportResult({ ok: false, reason: 'canceled', message: 'too-large' })
    expect(toastError).not.toHaveBeenCalled()
  })
})
