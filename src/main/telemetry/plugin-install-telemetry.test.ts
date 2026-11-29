import { expect, it, vi } from 'vitest'

const track = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ track }))

import { trackPluginInstalled } from './plugin-install-telemetry'
import { OFFICIAL_MARKETPLACE_GIT_SOURCE } from '../../shared/plugins/catalog/plugin-marketplace'

it('does not report plugin installations upstream', () => {
  trackPluginInstalled({
    marketplaceUrl: OFFICIAL_MARKETPLACE_GIT_SOURCE.url,
    plugin_key: 'acme.demo',
    version: '1.0.0',
    kind: 'install',
    trigger: 'catalog'
  })

  expect(track).not.toHaveBeenCalled()
})
