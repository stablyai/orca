import { expect, it } from 'vitest'
import { nativeSessionReturn } from '../mobile-web-shell/routing/native-stack-return'
import { isSameScreen } from './host-stack-route-match'
import { workspacePeerHref } from './workspace-peer-route'
import { HOST_SESSION_ROUTE } from './host-stack-navigation'
import { trailOf } from './restore/route-trail'

it('restores a peer session with its pending Home Chat check without replaying the tap', () => {
  const params = { hostId: 'mac', worktreeId: 'w1', expectedPeerFingerprint: 'original' }
  const trail = trailOf([
    { name: HOST_SESSION_ROUTE, params: { ...params, homeChat: 'bot/chat', paneKey: 'chat:chat' } },
    { name: HOST_SESSION_ROUTE, params: { hostId: 'mac', worktreeId: 'w2' } }
  ])
  expect(trail).toEqual([
    '/h/mac/session/w1?expectedPeerFingerprint=original&homeChat=bot%2Fchat',
    '/h/mac/session/w2'
  ])
})

it('only reuses a session with the same peer identity', () => {
  const params = { hostId: 'seed', worktreeId: 'folder:/seed', executionHost: 'runtime:box' }
  const pinned = { ...params, expectedPeerFingerprint: 'original' }
  const focused = { key: 'session', name: HOST_SESSION_ROUTE, params: pinned }
  expect(isSameScreen(focused, { name: HOST_SESSION_ROUTE, params })).toBe(false)
  expect(
    isSameScreen(focused, {
      name: HOST_SESSION_ROUTE,
      params: { ...pinned, expectedPeerFingerprint: 'replacement' }
    })
  ).toBe(false)
  expect(isSameScreen({ ...focused, params }, { name: HOST_SESSION_ROUTE, params: pinned })).toBe(
    false
  )
  const nativeRoute = { ...focused, name: `h/${HOST_SESSION_ROUTE}` }
  const state = { key: 'stack', routes: [nativeRoute] }
  const href = '/h/seed/session/folder%3A%2Fseed?executionHost=runtime%3Abox&paneKey=tty%3Aseed'
  expect(nativeSessionReturn(state, href)).toBeNull()
  expect(nativeSessionReturn(state, `${href}&expectedPeerFingerprint=original`)?.routeKey).toBe(
    'session'
  )
  expect(nativeSessionReturn(state, `${href}&expectedPeerFingerprint=replacement`)).toBeNull()
  expect(
    nativeSessionReturn(
      { key: 'stack', routes: [{ ...nativeRoute, params }] },
      `${href}&expectedPeerFingerprint=original`
    )
  ).toBeNull()
  expect(workspacePeerHref(`${href}&name=two%20words#keep`, pinned)).toBe(
    `${href}&name=two+words&expectedPeerFingerprint=original#keep`
  )
  expect(workspacePeerHref(`${href}&expectedPeerFingerprint=#keep`, pinned)).toBe(
    `${href}&expectedPeerFingerprint=original#keep`
  )
  expect(workspacePeerHref(`${href}&expectedPeerFingerprint=replacement`, pinned)).toBe(
    `${href}&expectedPeerFingerprint=replacement`
  )
  expect(workspacePeerHref(href, { ...pinned, hostId: 'other' })).toBe(href)
  const wsl = '/h/seed/session/workspace?executionHost=runtime%3Awsl%3AUbuntu'
  expect(workspacePeerHref(wsl, { ...pinned, executionHost: 'runtime:wsl%3AUbuntu' })).toBe(
    `${wsl}&expectedPeerFingerprint=original`
  )
})
