import { describe, expect, it } from 'vitest'
import { chromeWebStoreExtensionStatus } from './browser-extension-webstore-install-flow'

describe('chromeWebStoreExtensionStatus', () => {
  it('parses a UTF-8 BOM-prefixed store manifest', () => {
    const rawMv2 = `\uFEFF${JSON.stringify({
      name: 'Legacy Tool',
      version: '1.0.0',
      manifest_version: 2
    })}`

    expect(chromeWebStoreExtensionStatus(false, rawMv2)).toBe('deprecated_manifest_version')
  })
})
