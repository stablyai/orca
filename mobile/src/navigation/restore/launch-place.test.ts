import { describe, expect, it } from 'vitest'
import { trailOf } from './route-trail'
import {
  isAtHome,
  launchPlaceToRestore,
  pageSessionAfter,
  placeHrefOf,
  placeSessionTarget,
  readLaunchPlace,
  type LaunchPlace
} from './launch-place'

const HOUR = 60 * 60 * 1000
const NOW = 1_800_000_000_000
const CHAT = '/h/mac/session/repo%3A%3A%2Fcode%2Fapp?standalone=1&executionHost=runtime%3Abox'

const inHostStack = (name: string, params: object, key = 'screen') => ({
  index: 1,
  routes: [{ name: 'index' }, { name: 'h', state: { index: 0, routes: [{ key, name, params }] } }]
})
const NO_PAGES = new Map<string, string>()

it('restores a pending Home Chat check beneath another screen without replaying the tap', () => {
  const name = '[hostId]/session/[worktreeId]'
  const trail = trailOf([
    {
      name,
      params: { hostId: 'mac', worktreeId: 'w1', homeChat: 'bot/chat', paneKey: 'chat:chat' }
    },
    { name, params: { hostId: 'mac', worktreeId: 'w2' } }
  ])
  expect(trail).toEqual(['/h/mac/session/w1?homeChat=bot%2Fchat', '/h/mac/session/w2'])
})

describe('placeHrefOf', () => {
  it('names the session the page shows, not the host list it runs in', () => {
    const state = inHostStack('[hostId]/index', { hostId: 'mac' })
    expect(placeHrefOf(state, new Map([['screen', CHAT]]))).toBe(CHAT)
    expect(placeHrefOf(state, NO_PAGES)).toBe('/h/mac')
  })

  it('ignores a session of another computer that the page names', () => {
    const state = inHostStack('[hostId]/index', { hostId: 'mac' })
    const other = new Map([['screen', '/h/other/session/w1']])
    expect(placeHrefOf(state, other)).toBe('/h/mac')
  })

  it('names a session its page has not taken yet', () => {
    const open = encodeURIComponent(`${CHAT}&paneKey=tty%3A1&openIntent=1&homeDraft=hi`)
    const state = inHostStack('[hostId]/index', { hostId: 'mac', open })
    expect(placeHrefOf(state, NO_PAGES)).toBe(CHAT)
  })

  it('drops one-shot requests and keeps what names the screen', () => {
    expect(
      placeHrefOf(
        inHostStack('[hostId]/automations', { hostId: 'mac', new: '1', automation: 'a' }),
        NO_PAGES
      )
    ).toBe('/h/mac/automations')
    expect(
      placeHrefOf(
        inHostStack('[hostId]/files/preview/[worktreeId]', {
          hostId: 'mac',
          worktreeId: 'repo::/code/app',
          relativePath: 'src/a b.ts'
        }),
        NO_PAGES
      )
    ).toBe('/h/mac/files/preview/repo%3A%3A%2Fcode%2Fapp?relativePath=src%2Fa+b.ts')
  })

  it('reads the screen under an overlay, and nothing on Home', () => {
    const state = inHostStack('[hostId]/index', { hostId: 'mac' })
    expect(placeHrefOf({ routes: [...state.routes, { name: 'new-workspace' }] }, NO_PAGES)).toBe(
      '/h/mac'
    )
    expect(placeHrefOf({ routes: [{ name: 'index' }, { name: 'settings' }] }, NO_PAGES)).toBeNull()
  })
})

it('keeps a standalone session while its page shows another screen over it', () => {
  expect(pageSessionAfter(CHAT, '/h/mac')).toBe(CHAT)
  expect(pageSessionAfter('/h/mac/session/w1', '/h/mac')).toBeNull()
  expect(pageSessionAfter(CHAT, '/h/mac/session/w2')).toBe('/h/mac/session/w2')
})

it('round-trips a session href into the target a tap opens', () => {
  expect(placeSessionTarget(CHAT)).toEqual({
    name: '[hostId]/session/[worktreeId]',
    params: {
      hostId: 'mac',
      worktreeId: 'repo::/code/app',
      standalone: '1',
      executionHost: 'runtime:box'
    }
  })
  expect(placeSessionTarget('/h/mac/tasks')).toBeNull()
})

it('takes only a launch still on Home as safe to push over', () => {
  expect(isAtHome({ routes: [{ name: '__root', state: { routes: [{ name: 'index' }] } }] })).toBe(
    true
  )
  expect(isAtHome({ routes: [{ name: 'index' }, { name: 'pair-confirm' }] })).toBe(false)
  expect(isAtHome(undefined)).toBe(false)
})

describe('launchPlaceToRestore', () => {
  const place: LaunchPlace = { href: CHAT, tab: 'bots', leftAt: NOW - HOUR, attempts: 0 }
  const args = { place, now: NOW, explicitLaunch: false, pairedHostIds: new Set(['mac']) }

  it('restores for four hours after leaving', () => {
    expect(launchPlaceToRestore({ ...args, place: { ...place, leftAt: NOW - 4 * HOUR } })).toEqual({
      ...place,
      leftAt: NOW - 4 * HOUR
    })
    expect(
      launchPlaceToRestore({ ...args, place: { ...place, leftAt: NOW - 4 * HOUR - 1 } })
    ).toBeNull()
  })

  it('gives way to a notification or link, and to a screen that keeps closing the app', () => {
    expect(launchPlaceToRestore({ ...args, explicitLaunch: true })).toBeNull()
    expect(launchPlaceToRestore({ ...args, place: { ...place, attempts: 1 } })).not.toBeNull()
    expect(launchPlaceToRestore({ ...args, place: { ...place, attempts: 2 } })).toBeNull()
  })

  it('reopens only the tab when the computer is no longer paired', () => {
    expect(launchPlaceToRestore({ ...args, pairedHostIds: new Set(['other']) })).toEqual({
      ...place,
      href: null
    })
  })
})

it('reads back only a well-formed stored place', () => {
  const stored = { href: CHAT, tab: 'feed', leftAt: NOW, attempts: 0 }
  expect(readLaunchPlace(JSON.stringify(stored))).toEqual(stored)
  expect(readLaunchPlace(JSON.stringify({ ...stored, href: 'https://evil.test/h/mac' }))).toBeNull()
  expect(readLaunchPlace(JSON.stringify({ ...stored, href: '/h/mac/../../pair' }))).toBeNull()
  expect(readLaunchPlace('{')).toBeNull()
  expect(readLaunchPlace(null)).toBeNull()
})
