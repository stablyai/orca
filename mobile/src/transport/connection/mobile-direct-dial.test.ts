import { expect, it } from 'vitest'
import { DirectRouteController } from '../../../../src/shared/remote-runtime/routes/direct-route-controller'
import { routePreferences } from '../../../../src/shared/remote-runtime/routes/route-preferences'
import { MobileDirectDial } from './mobile-direct-dial'
import { waitForAuthenticatedSession } from '../relay/mobile-direct-endpoint-probe'
import { FakeSession } from './mobile-endpoint-supervisor-test-fakes'

it('discards a late handshake and its compatibility verdict after editing priorities', async () => {
  const lan = 'ws://192.168.5.3:6768'
  const vpn = 'ws://100.85.0.6:6768'
  const host = { paired: lan, prefs: routePreferences(lan), noteAttempt: () => {} }
  host.prefs.routes.push({ id: 'r1-0', source: 'learned', url: vpn })
  const dial = new MobileDirectDial(host)
  expect(dial.begin().endpoint).toBe(lan)
  const check = dial.checkStatus(async () => ({
    id: 'stale',
    ok: true,
    result: { protocolVersion: 1 }
  }))
  host.prefs.revision++
  host.prefs.routes.reverse()
  await check
  expect(dial.accepts(lan)).toBe(false)
  expect(dial.incompatible).toBe(false)
  expect(dial.advance()).toBe(true)
  expect(dial.begin().endpoint).toBe(vpn)
  expect(dial.accepts(vpn)).toBe(true)
})

it('cannot adopt an address while removing it from a disconnected host', async () => {
  const paired = 'ws://192.168.5.3:6768'
  const vpn = 'ws://100.85.0.6:6768'
  const prefs = routePreferences(paired)
  prefs.routes.unshift({ id: 'r1-0', source: 'learned', url: vpn })
  const saving = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const routes = new DirectRouteController(paired, prefs, {
    probe: async (value) => ({ value }),
    discover: async () => [],
    changed: () => {},
    save: async () => {
      started.resolve()
      await saving.promise
    }
  })
  const removal = routes.edit({ kind: 'remove', id: 'r1-0' }, 0)
  await started.promise
  const dial = new MobileDirectDial(routes)
  expect(dial.begin().endpoint).toBe(vpn)
  expect(dial.accepts(vpn)).toBe(false)
  saving.resolve()
  await removal
  expect(dial.accepts(vpn)).toBe(false)
  expect(dial.advance()).toBe(true)
  expect(dial.begin().endpoint).toBe(paired)
})

it('holds Relay during the first direct round, forever when pinned, and on a pairing refusal', () => {
  const lan = 'ws://192.168.5.3:6768'
  const vpn = 'ws://100.85.0.6:6768'
  const host = { paired: lan, prefs: routePreferences(lan), noteAttempt: () => {} }
  host.prefs.routes.push({ id: 'r1-0', source: 'learned', url: vpn })
  const dial = new MobileDirectDial(host)
  expect(dial.holdsRelay).toBe(true)
  expect(dial.begin().endpoint).toBe(lan)
  expect(dial.advance()).toBe(true)
  expect(dial.begin().endpoint).toBe(vpn)
  expect(dial.holdsRelay).toBe(true)
  expect(dial.advance()).toBe(false)
  expect(dial.holdsRelay).toBe(false)
  expect(dial.begin().endpoint).toBe(lan)

  host.prefs.pinnedId = 'r1-0'
  expect(dial.accepts(lan)).toBe(false)
  expect(dial.begin().endpoint).toBe(vpn)
  expect(dial.advance()).toBe(false)
  expect(dial.holdsRelay).toBe(true)
  expect(dial.begin().endpoint).toBe(vpn)
  dial.authenticated()
  host.prefs.pinnedId = null
  dial.refused()
  expect(dial.advance()).toBe(false)
  expect(dial.begin().endpoint).toBe(vpn)
  expect(dial.holdsRelay).toBe(true)
})

it('allows one explicit device-key fallback without retrying transport failures on a probe', async () => {
  const paired = 'ws://192.168.5.3:6768'
  const dial = new MobileDirectDial(
    { paired, prefs: routePreferences(paired), noteAttempt: () => {} },
    paired
  )
  const probe = new FakeSession('handshaking')
  const ready = waitForAuthenticatedSession(probe, 5000, undefined, dial.canRetryProbe)
  dial.retryWithToken()
  probe.publishState('reconnecting')
  expect(dial.begin().endpoint).toBe(paired)
  probe.publishState('connected')
  await ready
  const offline = new FakeSession('connecting')
  const failed = waitForAuthenticatedSession(offline, 5000, undefined, dial.canRetryProbe)
  offline.publishState('reconnecting')
  await expect(failed).rejects.toThrow('reconnecting')
})

it('rechecks a blocked host after its last backup is removed', async () => {
  const paired = 'ws://192.168.5.3:6768'
  const prefs = routePreferences(paired)
  prefs.routes.push({ id: 'r1-0', source: 'learned', url: 'ws://100.85.0.6:6768' })
  const dial = new MobileDirectDial({ paired, prefs, noteAttempt: () => {} })
  dial.begin()
  const blocked = await dial.checkStatus(async () => ({
    id: 'a',
    ok: true,
    result: { protocolVersion: 1 }
  }))
  expect(dial.accepts(paired)).toBe(true)
  dial.authenticated(blocked)
  expect(dial.incompatible).toBe(true)
  prefs.routes.pop()
  dial.begin()
  const compatible = await dial.checkStatus(async () => ({
    id: 'b',
    ok: true,
    result: { protocolVersion: 3 }
  }))
  expect(dial.accepts(paired)).toBe(true)
  dial.authenticated(compatible)
  expect(dial.incompatible).toBe(false)
})
