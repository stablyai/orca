import { expect, it } from 'vitest'
import { DECLARED_RPC_CALLERS } from '../../callers/declared-rpc-callers.generated'
import { MOBILE_RPC_METHOD_ALLOWLIST } from '../../server/runtime-rpc-mobile-method-allowlist'
import { MOBILE_RPC_METHOD_ROUTES } from '../../server/runtime-rpc-mobile-method-routing'

const PHONE_PANEL_METHODS = ['plugins.list', 'plugins.readPanelEntry', 'plugins.panelAction']

it('lets a phone reach only the plugin methods its panels use, on the paired desktop, and no teammate any', () => {
  const pluginMethods = Object.keys(DECLARED_RPC_CALLERS).filter((method) =>
    method.startsWith('plugins.')
  )
  expect(pluginMethods).toEqual(expect.arrayContaining(PHONE_PANEL_METHODS))
  expect(pluginMethods.length).toBeGreaterThan(PHONE_PANEL_METHODS.length)

  for (const method of pluginMethods) {
    // The allowlist is what a phone's socket admits; the route is the host that answers.
    expect(MOBILE_RPC_METHOD_ALLOWLIST.has(method), method).toBe(
      PHONE_PANEL_METHODS.includes(method)
    )
    expect(MOBILE_RPC_METHOD_ROUTES.get(method), method).toBe(
      PHONE_PANEL_METHODS.includes(method) ? 'paired-desktop' : undefined
    )
    expect(DECLARED_RPC_CALLERS[method]?.teammate, method).toBe('refused')
  }
})
