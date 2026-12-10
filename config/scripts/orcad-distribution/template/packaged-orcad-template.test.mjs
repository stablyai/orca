import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { orcadTemplateMacEntitlements } = require('./packaged-orcad-template.cjs')

const ENTITLEMENTS = '/repo/resources/build/entitlements.mac.plist'
const TEMPLATE_DIR = join('/app/Contents/Resources', 'orcad-template')

describe('orcadTemplateMacEntitlements', () => {
  it('gives the orcad server binary the app entitlements', () => {
    const orcad = join(TEMPLATE_DIR, 'targets', 'darwin-arm64', 'orcad')
    expect(orcadTemplateMacEntitlements(orcad, ENTITLEMENTS)).toBe(ENTITLEMENTS)
  })

  it('signs other template binaries with default entitlements', () => {
    for (const path of [
      join('/app/Contents/Resources', 'ripgrep', 'darwin-arm64', 'rg'),
      join(TEMPLATE_DIR, 'targets', 'darwin-x64', 'orcad-browser'),
      join(TEMPLATE_DIR, 'targets', 'darwin-x64', 'orcad.node'),
      join(TEMPLATE_DIR, 'orcad', 'addon.node')
    ]) {
      expect(orcadTemplateMacEntitlements(path, ENTITLEMENTS)).toBeUndefined()
    }
  })
})
