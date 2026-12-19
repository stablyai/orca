import { describe, expect, it } from 'vitest'
import { buildAppFontFamily, chineseFontFallbacks } from './app-font-family'

describe('buildAppFontFamily', () => {
  it('leaves a keyword bare and lists each fallback the setting does not name', () => {
    expect(buildAppFontFamily('')).toBe(
      '"Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    )
    expect(buildAppFontFamily('segoe ui')).toBe(
      '"segoe ui", "Geist", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    )
    expect(buildAppFontFamily('system-ui')).toBe(
      'system-ui, "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    )
  })

  it('leaves Han glyphs to the system for Japanese and Traditional Chinese readers', () => {
    expect(chineseFontFallbacks(['en-US', 'ja', 'zh-CN'])).toEqual([])
    expect(chineseFontFallbacks(['zh-TW'])).toEqual([])
    expect(chineseFontFallbacks(['zh-Hant-HK'])).toEqual([])
    expect(chineseFontFallbacks(['en-US', 'zh-Hans-HK', 'ja'])).toContain('PingFang SC')
    expect(chineseFontFallbacks(['en-US'])).toContain('PingFang SC')
  })
})
