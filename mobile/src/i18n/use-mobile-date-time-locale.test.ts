import { describe, expect, it, vi } from 'vitest'
import { resolveMobileDateTimeLocale } from './use-mobile-date-time-locale'

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-GB' }] }))

describe('resolveMobileDateTimeLocale', () => {
  it('preserves matching UK English region with implicit or compatible script', () => {
    expect(resolveMobileDateTimeLocale('en')).toBe('en-GB')
    expect(resolveMobileDateTimeLocale('en', ['en-GB'])).toBe('en-GB')
    expect(resolveMobileDateTimeLocale('en', ['en-Latn-GB'])).toBe('en-GB')
    expect(resolveMobileDateTimeLocale('en', ['en_gb'])).toBe('en-GB')
  })

  it('falls back when primary language or explicit script mismatches', () => {
    expect(resolveMobileDateTimeLocale('en', ['fr-FR'])).toBe('en')
    expect(resolveMobileDateTimeLocale('ja', ['en-GB'])).toBe('ja')
    expect(resolveMobileDateTimeLocale('en', ['en-Cyrl-GB'])).toBe('en')
    expect(resolveMobileDateTimeLocale('ru', ['ru-Latn-RU'])).toBe('ru')
    expect(resolveMobileDateTimeLocale('ja', ['ja-Latn-JP'])).toBe('ja')
  })

  it('inspects only the primary device locale preference', () => {
    expect(resolveMobileDateTimeLocale('en', ['fr-FR', 'en-GB'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en', 'en-GB'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-Cyrl-GB', 'en-GB'])).toBe('en')
  })

  it('falls back when the primary region is missing or invalid', () => {
    expect(resolveMobileDateTimeLocale('en', [])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', [''])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-Latn'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-USA'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-12'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-1234'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-G'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-1A'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['123-GB'])).toBe('en')
  })

  it('preserves Chinese script distinctions and rejects conflicting script or region', () => {
    expect(resolveMobileDateTimeLocale('zh', ['zh-CN'])).toBe('zh-Hans-CN')
    expect(resolveMobileDateTimeLocale('zh', ['zh-SG'])).toBe('zh-Hans-SG')
    expect(resolveMobileDateTimeLocale('zh', ['zh-Hans-TW'])).toBe('zh-Hans-TW')
    expect(resolveMobileDateTimeLocale('zh', ['zh-TW'])).toBe('zh-Hans')
    expect(resolveMobileDateTimeLocale('zh', ['zh-Hant-HK'])).toBe('zh-Hans')
    expect(resolveMobileDateTimeLocale('zh', ['zh-Latn-CN'])).toBe('zh-Hans')
    expect(resolveMobileDateTimeLocale('zh-Hant', ['zh-TW'])).toBe('zh-Hant-TW')
    expect(resolveMobileDateTimeLocale('zh-Hant', ['zh-HK'])).toBe('zh-Hant-HK')
    expect(resolveMobileDateTimeLocale('zh-Hant', ['zh-Hant-SG'])).toBe('zh-Hant-SG')
    expect(resolveMobileDateTimeLocale('zh-Hant', ['zh-CN'])).toBe('zh-Hant')
    expect(resolveMobileDateTimeLocale('zh-Hant', ['zh-Hans-TW'])).toBe('zh-Hant')
  })

  it('handles Portuguese regions without duplicating pt-BR fallback', () => {
    expect(resolveMobileDateTimeLocale('pt', ['pt-PT'])).toBe('pt-PT')
    expect(resolveMobileDateTimeLocale('pt', ['pt-Latn-PT'])).toBe('pt-PT')
    expect(resolveMobileDateTimeLocale('pt', ['pt-BR'])).toBe('pt-BR')
    expect(resolveMobileDateTimeLocale('pt', ['pt-Cyrl-PT'])).toBe('pt-BR')
    expect(resolveMobileDateTimeLocale('pt', ['pt'])).toBe('pt-BR')
  })

  it('preserves UN M.49 numeric regions', () => {
    expect(resolveMobileDateTimeLocale('es', ['es-419'])).toBe('es-419')
    expect(resolveMobileDateTimeLocale('en', ['en-150'])).toBe('en-150')
    expect(resolveMobileDateTimeLocale('en', ['en-Latn-001'])).toBe('en-001')
  })

  it('strips Unicode and private-use extensions without mistaking them for regions', () => {
    expect(resolveMobileDateTimeLocale('en', ['en-GB-u-hc-h12'])).toBe('en-GB')
    expect(resolveMobileDateTimeLocale('en', ['en-Latn-GB-u-ca-gregory-hc-h23'])).toBe('en-GB')
    expect(resolveMobileDateTimeLocale('en', ['en-u-hc-h23'])).toBe('en')
    expect(resolveMobileDateTimeLocale('en', ['en-x-gb'])).toBe('en')
  })
})
