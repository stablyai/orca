import { describe, expect, it } from 'vitest'
import {
  codexBackgroundCompactionThreadConfig,
  codexConfigHasDefaultAutoCompactLimit,
  codexSupportsAsyncCompaction
} from './codex-background-compaction'

describe('codex-background-compaction', () => {
  it('gates async compaction to non-prerelease Codex 0.163.0 and above', () => {
    expect(codexSupportsAsyncCompaction(undefined)).toBe(false)
    expect(codexSupportsAsyncCompaction('0.162.1')).toBe(false)
    expect(codexSupportsAsyncCompaction('0.163.0-alpha.1')).toBe(false)
    expect(codexSupportsAsyncCompaction('0.163.0')).toBe(true)
    expect(codexSupportsAsyncCompaction('0.164.0-beta.1')).toBe(true)
    expect(codexSupportsAsyncCompaction('0.177.3')).toBe(true)
  })

  it('uses the 85% threshold only when config/read leaves model_auto_compact_token_limit unset', () => {
    const defaultCfg = { config: { model_auto_compact_token_limit: null } }
    const customCfg = { config: { model_auto_compact_token_limit: 100_000 } }
    expect(codexConfigHasDefaultAutoCompactLimit(undefined)).toBe(false)
    expect(codexConfigHasDefaultAutoCompactLimit(customCfg)).toBe(false)
    expect(codexConfigHasDefaultAutoCompactLimit(defaultCfg)).toBe(true)

    expect(
      codexBackgroundCompactionThreadConfig({
        enabled: true,
        version: '0.162.1',
        configRead: defaultCfg
      })
    ).toBeNull()
    expect(
      codexBackgroundCompactionThreadConfig({
        enabled: false,
        version: '0.177.3',
        configRead: defaultCfg
      })
    ).toBeNull()
    expect(
      codexBackgroundCompactionThreadConfig({
        enabled: true,
        version: '0.177.3',
        configRead: defaultCfg
      })
    ).toEqual({
      'features.async_compaction': { enabled: true, model_async_compact_threshold_percent: 85 },
      suppress_unstable_features_warning: true
    })
    expect(
      codexBackgroundCompactionThreadConfig({
        enabled: true,
        version: '0.177.3',
        configRead: customCfg
      })
    ).toEqual({ 'features.async_compaction': true, suppress_unstable_features_warning: true })
    expect(
      codexBackgroundCompactionThreadConfig({
        enabled: true,
        version: '0.177.3'
      })
    ).toEqual({ 'features.async_compaction': true, suppress_unstable_features_warning: true })
  })
})
