import { describe, expect, it } from 'vitest'
import {
  mergeCookieImportRecord,
  siteChangedSinceImport,
  siteValuesDiffer,
  type CookieFingerprint
} from './cookie-import-record-model'

const chrome = { browserFamily: 'chrome', profileDirectory: 'Profile 1', profileName: 'Work' }
const NOW = 1_000_000

function cookie(name: string, hash: string, expires?: number): CookieFingerprint {
  return { n: name, d: '.github.com', p: '/', k: null, h: hash, ...(expires ? { e: expires } : {}) }
}

describe('cookie import record', () => {
  it('treats a sign-out, rotation, or new HttpOnly cookie as changed in Orca, but not expiry or script cookies', () => {
    const imported = [cookie('user_session', 'a'), cookie('_gh_sess', 'b', NOW + 60)]
    expect(siteChangedSinceImport(imported, imported, NOW)).toBe(false)
    expect(siteChangedSinceImport(imported, [...imported, cookie('_ga', 'z')], NOW)).toBe(false)
    expect(
      siteChangedSinceImport(imported, [...imported, { ...cookie('auth_sid', 'x'), ho: 1 }], NOW)
    ).toBe(true)
    expect(siteChangedSinceImport(imported, [cookie('_gh_sess', 'b', NOW + 60)], NOW)).toBe(true)
    expect(siteChangedSinceImport(imported, [cookie('user_session', 'c'), imported[1]!], NOW)).toBe(
      true
    )
    expect(siteChangedSinceImport(imported, [imported[0]!], NOW + 61)).toBe(false)
    const replaced = [imported[0]!, cookie('_gh_sess', 'b2', NOW + 200)]
    expect(siteChangedSinceImport(imported, replaced, NOW + 61)).toBe(true)
  })

  it('detects a missing or rotated partition even when a twin still has the old value', () => {
    const base = cookie('sid', 'a')
    const first: CookieFingerprint = { ...base, k: ['https://example.org', false] }
    const second: CookieFingerprint = { ...base, k: ['https://example.org', true] }
    expect(siteChangedSinceImport([first, second], [first, second], NOW)).toBe(false)
    expect(siteChangedSinceImport([first, second], [first], NOW)).toBe(true)
    expect(siteChangedSinceImport([first, second], [first, { ...second, h: 'b' }], NOW)).toBe(true)
    expect(siteChangedSinceImport([{ ...base, k: undefined }], [first], NOW)).toBe(true)
  })

  it('counts a refresh as writing only when a value appeared or changed', () => {
    const before = [cookie('user_session', 'a')]
    expect(siteValuesDiffer(before, [cookie('user_session', 'a', NOW)])).toBe(false)
    expect(siteValuesDiffer(before, [cookie('user_session', 'a', NOW)], true)).toBe(true)
    expect(siteValuesDiffer(before, [cookie('user_session', 'b')])).toBe(true)
  })

  it('keeps each site its own import time, with a full import counting for every site', () => {
    const site = (importedAt: number) => ({ importedAt, cookies: [] })
    const full = mergeCookieImportRecord(null, {
      source: chrome,
      full: true,
      at: 100,
      sites: { 'github.com': site(100), 'linear.app': site(100) }
    })
    const scoped = mergeCookieImportRecord(full, {
      source: chrome,
      full: false,
      at: 200,
      sites: { 'github.com': site(200) }
    })
    expect(scoped.sites['github.com']?.importedAt).toBe(200)
    expect(scoped.sites['linear.app']?.importedAt).toBe(100)
    expect(scoped.fullImportAt).toBe(100)

    const other = mergeCookieImportRecord(scoped, {
      source: { ...chrome, profileDirectory: 'Default' },
      full: false,
      at: 300,
      sites: { 'notion.so': site(300) }
    })
    expect(Object.keys(other.sites)).toEqual(['notion.so'])
    expect(other.fullImportAt).toBeNull()
  })
})
