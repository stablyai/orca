import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hasCachedValidBundledMobileWebBundle,
  hasValidBundledMobileWebBundle,
  loadBundledMobileWebBundle
} from './bundled-mobile-web-bundle'
import {
  installMobileWebBundleAppPath,
  writeSyntheticMobileWebBundle
} from './mobile-web-bundle.test-fixture'

let scratch: string

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'orca-bundled-mobile-web-bundle-'))
  installMobileWebBundleAppPath(scratch)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('hasValidBundledMobileWebBundle', () => {
  it('returns false when out/mobile-web/manifest.json does not exist', () => {
    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('returns false when manifest.json is truncated or invalid JSON', () => {
    const bundleRoot = join(scratch, 'out', 'mobile-web')
    mkdirSync(bundleRoot, { recursive: true })
    writeFileSync(join(bundleRoot, 'manifest.json'), '{"schemaVersion":1,', 'utf8')

    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('returns false when manifest.json does not match the manifest contract', () => {
    const bundleRoot = join(scratch, 'out', 'mobile-web')
    mkdirSync(bundleRoot, { recursive: true })
    writeFileSync(join(bundleRoot, 'manifest.json'), JSON.stringify({ schemaVersion: 999 }), 'utf8')

    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('caches a validated manifest to avoid repeated sync reads and clears cache when async load sees it gone', async () => {
    const bundleRoot = join(scratch, 'out', 'mobile-web')
    mkdirSync(bundleRoot, { recursive: true })
    writeFileSync(join(bundleRoot, 'manifest.json'), 'not-json', 'utf8')
    expect(hasValidBundledMobileWebBundle()).toBe(false)

    writeSyntheticMobileWebBundle(bundleRoot, 1)
    expect(hasValidBundledMobileWebBundle()).toBe(true)

    // Removing the file does not trigger a repeated sync read while the validated root is cached.
    rmSync(join(bundleRoot, 'manifest.json'))
    expect(hasValidBundledMobileWebBundle()).toBe(true)

    // An async load observes the missing file and invalidates the cached verdict.
    expect(await loadBundledMobileWebBundle()).toBeNull()
    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('caches absent bundle probes for the reprobe window and picks up a newly built bundle after expiry or async load', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      expect(hasValidBundledMobileWebBundle()).toBe(false)

      // Bundle written during the negative-cache window is not re-probed synchronously.
      const bundleRoot = join(scratch, 'out', 'mobile-web')
      mkdirSync(bundleRoot, { recursive: true })
      writeSyntheticMobileWebBundle(bundleRoot, 1)
      expect(hasValidBundledMobileWebBundle()).toBe(false)

      // Advancing past the reprobe TTL picks up the new bundle.
      vi.advanceTimersByTime(5_000)
      expect(hasValidBundledMobileWebBundle()).toBe(true)

      // Removing and resetting via async load re-arms the negative cache, which a subsequent async load clears.
      rmSync(join(bundleRoot, 'manifest.json'))
      expect(await loadBundledMobileWebBundle()).toBeNull()
      writeSyntheticMobileWebBundle(bundleRoot, 2)
      expect(hasValidBundledMobileWebBundle()).toBe(false)
      expect(await loadBundledMobileWebBundle()).not.toBeNull()
      expect(hasValidBundledMobileWebBundle()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('non-blocking cached check schedules async reprobe after TTL and picks up a newly built bundle', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      expect(await loadBundledMobileWebBundle()).toBeNull()
      expect(hasCachedValidBundledMobileWebBundle()).toBe(false)

      const bundleRoot = join(scratch, 'out', 'mobile-web')
      mkdirSync(bundleRoot, { recursive: true })
      writeSyntheticMobileWebBundle(bundleRoot, 3)
      // Inside TTL: stays false without reprobing.
      expect(hasCachedValidBundledMobileWebBundle()).toBe(false)

      // Past TTL: schedules async load and flips true once resolved.
      vi.advanceTimersByTime(5_000)
      expect(hasCachedValidBundledMobileWebBundle()).toBe(false)
      expect(await loadBundledMobileWebBundle()).not.toBeNull()
      expect(hasCachedValidBundledMobileWebBundle()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
