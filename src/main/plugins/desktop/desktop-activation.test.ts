import { describe, expect, it } from 'vitest'
import { gatePluginHostCall } from '../../../shared/plugins/capabilities/plugin-capability-gate'
import {
  PLUGIN_DESKTOP_API,
  desktopPickResult
} from '../../../shared/plugins/workers/plugin-host-api-desktop'
import { DesktopActivation } from './desktop-activation'

describe('desktop authority', () => {
  it('cannot be transferred, replayed, spent concurrently or redeemed after cancellation', () => {
    const grant = new DesktopActivation('demo.draft', 'v1', 'local-focus')
    const pick = () => grant.consume('demo.draft', grant.token, 'pick')
    const open = () => grant.consume('demo.draft', grant.token, 'panel')
    expect(() => grant.consume('other.plugin', grant.token, 'pick')).toThrow()
    expect(() => grant.consume('demo.draft', 'forged', 'pick')).toThrow()
    pick()
    expect(pick).toThrow()
    expect(open).toThrow()
    grant.cancel()
    expect(() => grant.releasePick()).toThrow()
    expect(open).toThrow()
  })

  it('admits just one panel after a successful selection', () => {
    const grant = new DesktopActivation('demo.draft', 'v1', 'local-focus')
    grant.consume('demo.draft', grant.token, 'pick')
    grant.releasePick()
    expect(() => grant.consume('demo.draft', grant.token, 'pick')).toThrow()
    grant.consume('demo.draft', grant.token, 'panel')
    expect(() => grant.consume('demo.draft', grant.token, 'panel')).toThrow()
  })

  it('rejects frames, missing consent, coordinates and excess selection data', () => {
    expect(
      gatePluginHostCall(
        { surface: 'panel', grantedCapabilities: ['desktop:pick'] },
        'desktop.pick'
      ).granted
    ).toBe(false)
    expect(
      gatePluginHostCall(
        { surface: 'worker', grantedCapabilities: ['desktop:shortcut'] },
        'desktop.pick'
      ).granted
    ).toBe(false)
    const params = PLUGIN_DESKTOP_API['desktop.pick'].params
    const activation = '710b31a9-137d-4076-89ad-b90aa48fdacf'
    expect(params.safeParse({ activation }).success).toBe(true)
    expect(params.safeParse({ activation, x: 1, y: 2 }).success).toBe(false)
    expect(desktopPickResult.safeParse({ kind: 'cancelled', text: 'private' }).success).toBe(false)
    expect(
      desktopPickResult.safeParse({ kind: 'text', text: 'hello', png: 'secret' }).success
    ).toBe(false)
    expect(
      desktopPickResult.safeParse({ kind: 'image', png: 'a'.repeat(983041), width: 1, height: 1 })
        .success
    ).toBe(false)
  })
})
