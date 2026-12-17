import { afterEach, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { formatMcpConfigError, formatMcpServerIssue } from './mcp-inspection-error-copy'

describe('MCP inspection error copy', () => {
  afterEach(async () => {
    await setRendererUiLanguage('en')
  })

  it('localizes config error codes and preserves JSON parse details or fallback errors', async () => {
    await setRendererUiLanguage('zh-Hant')

    expect(formatMcpConfigError({ errorCode: 'config-too-large' })).toBe(
      'MCP 設定超出檢視大小上限。'
    )
    expect(formatMcpConfigError({ errorCode: 'collection-too-large' })).toBe(
      'MCP 伺服器集合超出檢視上限。'
    )
    expect(formatMcpConfigError({ errorCode: 'invalid-json' })).toBe('JSON 無效')
    expect(
      formatMcpConfigError({ errorCode: 'invalid-json', errorDetail: 'Unexpected token' })
    ).toBe('Unexpected token')
    expect(formatMcpConfigError({ error: 'Legacy error' })).toBe('Legacy error')
    expect(formatMcpConfigError({})).toBeUndefined()
  })

  it.each([
    ['entry-not-object', '伺服器項目必須是物件。'],
    ['command-too-long', '命令超出 MCP 檢視欄位上限。'],
    ['url-too-long', 'URL 超出 MCP 檢視欄位上限。'],
    ['env-too-large', '環境變數超出 MCP 檢視欄位上限。'],
    ['missing-command-or-url', '缺少命令或 URL。'],
    ['missing-url', '缺少 URL。'],
    ['missing-command', '缺少命令。']
  ] as const)('localizes server issue code %s', async (issueCode, expectedZhHant) => {
    await setRendererUiLanguage('zh-Hant')
    expect(formatMcpServerIssue({ issueCode })).toBe(expectedZhHant)
  })

  it('falls back to raw issue when no issueCode is present', () => {
    expect(formatMcpServerIssue({ issue: 'Legacy issue' })).toBe('Legacy issue')
    expect(formatMcpServerIssue({})).toBeUndefined()
  })
})
