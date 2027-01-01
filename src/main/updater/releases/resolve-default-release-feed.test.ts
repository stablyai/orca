import { afterEach, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION as PROTO } from '../../daemon/protocol/daemon-protocol-version'
import type * as RR from './updater-release-readiness'
const { head, st, feed, rr } = vi.hoisted(() => {
  const [head, st, feed] = [vi.fn(), vi.fn(), vi.fn()]
  return { head, st, feed, rr: { requestReleaseHead: head, getPlatformManifestStatus: st } }
})
vi.mock('./updater-release-readiness', async (o) => ({ ...(await o<typeof RR>()), ...rr }))
vi.mock('./updater-release-feed-fetch', () => ({ fetchReleaseFeedTags: feed }))
import { resolveDefaultReleaseFeed } from './resolve-default-release-feed'
const GH = 'https://github.com/stablyai/orca/releases'
const READY: RR.PlatformManifestStatus = { readiness: 'ready', daemonProtocolVersion: PROTO }
const p1 = { currentVersion: '1.5.0', team: undefined, includePrerelease: false }
const p2 = { memberChannel: null, ignoreDelay: false, getUpdateDelayDays: () => 0 }
const resolve = () => resolveDefaultReleaseFeed({ ...p1, ...p2 })
const hd = (t: string) => head.mockResolvedValue({ statusCode: 302, redirectUrl: `${GH}/tag/${t}` })
const tag = (v: string) => ({ tag: `v${v}`, version: v, releasedAt: null })
const probes = (t: string) => st.mock.calls.filter(([x]) => x === t).length
const mockSt = (t: string, s: RR.PlatformManifestStatus) =>
  st.mockImplementation(async (x: string) => (x === t ? s : READY))
afterEach(() => vi.clearAllMocks())
it('resolveDefaultReleaseFeed uses HEAD fast-path, dedups probes, and falls through on held protocol', async () => {
  st.mockResolvedValue(READY)
  hd('v1.5.0')
  expect(await resolve()).toEqual({ kind: 'not-available', delayedUpdate: null })
  expect([head.mock.calls.length, feed.mock.calls.length]).toEqual([1, 0])
  hd('v1.6.0')
  const a = { kind: 'ready', url: `${GH}/download/v1.6.0`, tags: ['v1.6.0'] }
  const b = { includePrerelease: false, delayedUpdate: null, prereleaseFallback: null }
  expect(await resolve()).toEqual({ ...a, ...b, lastGoodTag: null, source: 'newer' })
  expect(feed).not.toHaveBeenCalled()
  vi.clearAllMocks()
  hd('v1.6.0')
  feed.mockResolvedValue([tag('1.6.0'), tag('1.5.1')])
  mockSt('v1.6.0', { readiness: 'not-ready', daemonProtocolVersion: null })
  const exp1 = { kind: 'ready', tags: ['v1.5.1'], lastGoodTag: 'v1.5.1', source: 'last-good' }
  expect(await resolve()).toMatchObject(exp1)
  expect([probes('v1.6.0'), probes('v1.5.1')]).toEqual([1, 1])
  st.mockResolvedValue(READY)
  expect(await resolve()).toMatchObject({ kind: 'ready', tags: ['v1.6.0'], source: 'newer' })
  expect(probes('v1.6.0')).toBe(2)
  vi.clearAllMocks()
  hd('v1.7.0')
  feed.mockResolvedValue([tag('1.7.0'), tag('1.6.0')])
  mockSt('v1.7.0', { readiness: 'ready', daemonProtocolVersion: PROTO - 1 })
  const exp2 = { kind: 'ready', url: `${GH}/download/v1.6.0`, tags: ['v1.6.0'], source: 'newer' }
  expect(await resolve()).toMatchObject(exp2)
  expect(probes('v1.7.0')).toBe(1)
})
