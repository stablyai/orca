import { describe, expect, it } from 'vitest'
import { pinnedLinkHost } from './pinned-link-host'

const HERE = 'h'.repeat(43)
const THERE = 't'.repeat(43)
const link = (host: string) => ({ botId: 'owner-bot', pin: { itemUid: 'item-uid', host } })
const known: Parameters<typeof pinnedLinkHost>[1] = {
  localFingerprint: HERE,
  webServerId: null,
  environments: [
    { id: 'other', peerFingerprint: 'o'.repeat(43) },
    { id: 'first', peerFingerprint: THERE },
    { id: 'second', peerFingerprint: THERE }
  ],
  sharedHosts: [],
  stateOf: () => 'live'
}

describe('the computer a pinned item link opens on', () => {
  it('is this one or its own pairing, and never another that is connected', () => {
    expect(pinnedLinkHost(link(HERE), known)).toEqual({
      kind: 'live',
      hostId: 'local',
      shared: false
    })
    expect(pinnedLinkHost(link(THERE), known)).toMatchObject({ hostId: 'runtime:first' })
    expect(pinnedLinkHost(link('x'.repeat(43)), known)).toEqual({ kind: 'unpaired' })
  })

  it('uses the connected one of two pairings with it', () => {
    const stateOf = (hostId: string) => (hostId === 'runtime:second' ? 'live' : 'away')
    expect(pinnedLinkHost(link(THERE), { ...known, stateOf })).toMatchObject({
      kind: 'live',
      hostId: 'runtime:second'
    })
    expect(
      pinnedLinkHost(link(THERE), {
        ...known,
        stateOf: (hostId) => (hostId === 'runtime:second' ? 'update-needed' : 'away')
      })
    ).toMatchObject({ kind: 'update-needed', hostId: 'runtime:second' })
    expect(pinnedLinkHost(link(THERE), { ...known, stateOf: () => 'away' })).toMatchObject({
      kind: 'away',
      hostId: 'runtime:first'
    })
  })

  it("reaches a teammate's computer only for the agent it shares", () => {
    const sharedHosts = [
      { environmentId: 'share-a', botId: 'another-bot', hostFingerprint: THERE },
      { environmentId: 'share-b', botId: 'owner-bot', hostFingerprint: THERE },
      { environmentId: 'share-c', botId: 'owner-bot' }
    ]
    const teammate = { ...known, environments: [], sharedHosts }
    expect(pinnedLinkHost(link(THERE), teammate)).toEqual({
      kind: 'live',
      hostId: 'runtime:share-b',
      shared: true
    })
    expect(
      pinnedLinkHost(link(THERE), { ...teammate, sharedHosts: [sharedHosts[0]!, sharedHosts[2]!] })
    ).toEqual({ kind: 'unpaired' })
  })

  it("is a browser's server where that server answers as the local runtime", () => {
    expect(pinnedLinkHost(link(HERE), { ...known, webServerId: 'web' })).toMatchObject({
      hostId: 'runtime:web'
    })
  })

  it("doesn't call a computer unpaired while this one can't say which it is", () => {
    const unread = { ...known, localFingerprint: undefined }
    expect(pinnedLinkHost(link(HERE), unread)).toEqual({ kind: 'unknown' })
    expect(pinnedLinkHost(link(THERE), unread)).toMatchObject({ hostId: 'runtime:first' })
  })
})
