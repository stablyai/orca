import { afterEach, expect, it } from 'vitest'
import {
  directSocketUrl,
  provideTailscale,
  resetUnreadableRoutes,
  retrySystemRoutes,
  setSystemRoute,
  setTailscaleForeground,
  TailscaleRouteError
} from './tailscale'

const endpoint = 'ws://100.68.3.99:7890'
const key = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE='
const peer = 'cs1uhCLEB_ttCYaQ8RMLfe1-wvf14dML2dUh8BU2N5M'
const otherKey = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI='
const native = {
  mode: () => 'on' as const,
  setMode() {},
  update: async () => '{"state":"login"}',
  route: () => 'ws://127.0.0.1:3456/embedded',
  systemRoutes: () => [peer]
}

afterEach(() => {
  setTailscaleForeground(false)
  provideTailscale(null)
})

it('keeps the system override on the paired key sharing an address after a failed save', async () => {
  provideTailscale({
    ...native,
    async setSystemRoutes() {
      throw new Error('storage full')
    }
  })
  await expect(setSystemRoute(peer, false)).rejects.toThrow('storage full')
  expect(directSocketUrl(endpoint, key)).toBe(endpoint)
  expect(directSocketUrl(endpoint, otherKey)).toBe('ws://127.0.0.1:3456/embedded')
})

it('blocks both paths until a retry recovers the saved network choices', () => {
  let locked = true
  provideTailscale({
    ...native,
    systemRoutes() {
      if (locked) {
        throw new Error('storage locked')
      }
      return [peer]
    }
  })
  expect(() => directSocketUrl(endpoint, key)).toThrow(TailscaleRouteError)
  expect(() => directSocketUrl(endpoint, otherKey)).toThrow(TailscaleRouteError)
  locked = false
  retrySystemRoutes()
  expect(directSocketUrl(endpoint, key)).toBe(endpoint)
  expect(directSocketUrl(endpoint, otherKey)).toBe('ws://127.0.0.1:3456/embedded')
})

it('persists a confirmed reset even if the choices recover before the queued write', async () => {
  let stored = ['truncated']
  const module = {
    ...native,
    systemRoutes: () => stored,
    async setSystemRoutes(peers: string[]) {
      stored = peers
    }
  }
  provideTailscale(module)
  expect(() => directSocketUrl(endpoint, key)).toThrow(TailscaleRouteError)
  const reset = resetUnreadableRoutes()
  stored = [peer]
  retrySystemRoutes()
  await reset
  provideTailscale(module)
  expect(directSocketUrl(endpoint, key)).toBe('ws://127.0.0.1:3456/embedded')
})

it('never treats a mode read error as permission to dial over the system network', () => {
  let locked = true
  provideTailscale({
    ...native,
    mode() {
      if (locked) {
        throw new Error('storage locked')
      }
      return 'on'
    }
  })
  expect(() => directSocketUrl(endpoint, otherKey)).toThrow(TailscaleRouteError)
  expect(directSocketUrl('ws://192.168.1.10:7890', key)).toBe('ws://192.168.1.10:7890')
  locked = false
  setTailscaleForeground(true)
  expect(directSocketUrl(endpoint, otherKey)).toBe('ws://127.0.0.1:3456/embedded')
})
