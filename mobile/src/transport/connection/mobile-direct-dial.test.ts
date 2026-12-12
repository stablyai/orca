import { expect, it } from 'vitest'
import { routePreferences } from '../../../../src/shared/remote-runtime/routes/route-preferences'
import { MobileDirectDial } from './mobile-direct-dial'

it('discards a late handshake after editing priorities and starts at the new first address', () => {
  const lan = 'ws://192.168.5.3:6768'
  const vpn = 'ws://100.85.0.6:6768'
  const host = { paired: lan, prefs: routePreferences(lan), noteAttempt: () => {} }
  host.prefs.routes.push({ id: 'r1-0', source: 'learned', url: vpn })
  const dial = new MobileDirectDial(host)
  expect(dial.begin().endpoint).toBe(lan)
  host.prefs.revision++
  host.prefs.routes.reverse()
  expect(dial.accepts(lan)).toBe(false)
  expect(dial.advance()).toBe(true)
  expect(dial.begin().endpoint).toBe(vpn)
  expect(dial.accepts(vpn)).toBe(true)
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

it('rechecks a blocked host after its last backup is removed', async () => {
  const paired = 'ws://192.168.5.3:6768'
  const prefs = routePreferences(paired)
  prefs.routes.push({ id: 'r1-0', source: 'learned', url: 'ws://100.85.0.6:6768' })
  const dial = new MobileDirectDial({ paired, prefs, noteAttempt: () => {} })
  await dial.checkStatus(async () => ({ id: 'a', ok: true, result: { protocolVersion: 1 } }))
  expect(dial.incompatible).toBe(true)
  prefs.routes.pop()
  await dial.checkStatus(async () => ({ id: 'b', ok: true, result: { protocolVersion: 3 } }))
  expect(dial.incompatible).toBe(false)
})
