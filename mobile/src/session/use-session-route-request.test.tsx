import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { seedTrailPane } from '../navigation/restore/session-trail-pane'
import { BackClaimScopeContext } from '../navigation/route-shown'
import { useSessionRouteRequest } from './use-session-route-request'

// A replaced document: the shell route still names the consumed tap, the rebuilt URL the pane shown.
const client = {
  getShellSession: () => ({ route: { pathname: '/h/h1/session/w1', params: { paneIntent: 'i' } } }),
  clearRouteParam: () => {},
  onRouteUpdate: () => () => {}
}
vi.mock('../transport/connection/client-context.web', () => ({
  usePageBridgeClient: () => client
}))
vi.mock('./session-shell-request', () => ({ useOwnsShellRequest: () => true }))
vi.mock('expo-router', () => ({
  useNavigation: () => ({ setParams: () => {} }),
  useLocalSearchParams: () => ({ paneKey: 'chat:1' })
}))

const mounted: ReturnType<typeof create>[] = []
afterEach(() => mounted.splice(0).forEach((renderer) => act(() => renderer.unmount())))

function requested(routeKey: string): string | null {
  let value: string | null = null
  function Probe() {
    value = useSessionRouteRequest('paneKey', 'paneIntent')?.value ?? null
    return null
  }
  act(() => {
    mounted.push(
      create(createElement(BackClaimScopeContext, { value: routeKey }, createElement(Probe)))
    )
  })
  return value
}

it('restores a rebuilt screen’s pane though the shell route names a consumed tap', () => {
  seedTrailPane('restored', 'chat:1')
  expect(requested('restored')).toBe('chat:1')
  // Not a rebuilt pane: the shell's intent, which named none, still beats the boot URL.
  expect(requested('other')).toBe(null)
})
