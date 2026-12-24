import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ensureBundledMobileWebBundleCheckedAsync,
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
  it.each([
    ['truncated JSON', '{"schemaVersion":1,'],
    ['an unsupported schema', '{"schemaVersion":999}']
  ])('only advertises an async validation and revokes it on %s', async (_, invalid) => {
    const root = join(scratch, 'out', 'mobile-web')
    writeSyntheticMobileWebBundle(root, 1)
    expect(hasValidBundledMobileWebBundle()).toBe(false)
    await ensureBundledMobileWebBundleCheckedAsync()
    expect(hasValidBundledMobileWebBundle()).toBe(true)

    writeFileSync(join(root, 'manifest.json'), invalid)
    expect(hasValidBundledMobileWebBundle()).toBe(true)
    expect(await loadBundledMobileWebBundle()).toBeNull()
    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('leaves an expired miss to the next async status check', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    await ensureBundledMobileWebBundleCheckedAsync()

    const root = join(scratch, 'out', 'mobile-web')
    writeSyntheticMobileWebBundle(root, 2)
    now.mockReturnValue(4_999)
    await ensureBundledMobileWebBundleCheckedAsync()
    now.mockReturnValue(5_000)
    expect(hasValidBundledMobileWebBundle()).toBe(false)

    await ensureBundledMobileWebBundleCheckedAsync()
    expect(hasValidBundledMobileWebBundle()).toBe(true)
  })

  it('advertises a replaced install on the first status check after its manifest returns', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(0)
    const root = join(scratch, 'out', 'mobile-web')
    writeSyntheticMobileWebBundle(root, 1)
    await ensureBundledMobileWebBundleCheckedAsync()

    rmSync(join(root, 'manifest.json'))
    expect(await loadBundledMobileWebBundle()).toBeNull()
    await ensureBundledMobileWebBundleCheckedAsync()
    expect(hasValidBundledMobileWebBundle()).toBe(false)

    writeSyntheticMobileWebBundle(root, 2)
    await ensureBundledMobileWebBundleCheckedAsync()
    expect(hasValidBundledMobileWebBundle()).toBe(true)
  })
})
