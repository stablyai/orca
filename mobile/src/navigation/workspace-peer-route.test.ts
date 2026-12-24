import { expect, it } from 'vitest'
import { nativeSessionReturn } from '../mobile-web-shell/routing/native-stack-return'
import { isSameScreen } from './host-stack-route-match'
import { workspacePeerHref } from './workspace-peer-route'
import { HOST_SESSION_ROUTE } from './host-stack-navigation'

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

it('replaces the bot source and runtime together when returning to an existing pane', () => {
  const params = { hostId: 'host', worktreeId: 'folder:/seed' }
  const route = { key: 'session', name: `h/${HOST_SESSION_ROUTE}`, params }
  const href = '/h/host/session/folder%3A%2Fseed?paneKey=chat'
  const guarded = nativeSessionReturn(
    { key: 'stack', routes: [route] },
    `${href}&expectedBotRuntimeId=runtime&expectedBotSourceId=source`
  )?.params
  expect(guarded).toMatchObject({ expectedBotRuntimeId: 'runtime', expectedBotSourceId: 'source' })
  const held = { ...route, params: { ...params, ...guarded } }
  const fresh = nativeSessionReturn({ key: 'stack', routes: [held] }, href)
  expect({ ...held.params, ...fresh?.params }).toMatchObject({
    expectedBotRuntimeId: '',
    expectedBotSourceId: ''
  })
})
