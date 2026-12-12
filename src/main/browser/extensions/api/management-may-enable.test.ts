import { expect, it } from 'vitest'
import type { InstalledBrowserExtension } from '../../../../shared/browser/extensions/browser-extension-types'
import { describeManagedBrowserExtension } from './management'

it('reports mayEnable only for a disabled extension, as Chrome does', () => {
  const installed: InstalledBrowserExtension = {
    id: 'a'.repeat(32),
    name: 'Example',
    version: '1.0.0',
    path: '/extensions/example',
    source: 'unpacked',
    iconPath: null,
    permissions: [],
    hostPermissions: [],
    optionsPage: null
  }

  expect(describeManagedBrowserExtension(installed, false, null)).toMatchObject({
    enabled: false,
    disabledReason: 'unknown',
    mayEnable: true
  })
  expect(describeManagedBrowserExtension(installed, true, null)).not.toHaveProperty('mayEnable')
})
