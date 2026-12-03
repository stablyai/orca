import { describe, expect, it } from 'vitest'
import type { HotelMailMessage } from '../../../../../shared/orchestration/hotel/hotel-mail-traffic'
import {
  addHotelMail,
  EMPTY_HOTEL_MAIL,
  expireHotelMail,
  HOTEL_MAIL_EXCHANGE_TTL_MS,
  indexHotelResidentAddresses,
  resolveHotelMailParty
} from './hotel-mail'
import type { HotelResident } from './hotel-residents'

function resident(key: string, hostId: string, sessionId: string): HotelResident {
  return {
    key,
    kind: 'session',
    hostId,
    name: key,
    fullName: key,
    state: 'working',
    reason: 'working',
    task: null,
    agentType: 'claude',
    projectId: 'p',
    projectName: 'p',
    worktreeId: 'w',
    worktreeName: 'w',
    workspaceKind: 'worktree',
    paneCount: 1,
    reveal: { worktreeId: 'w', tabId: 't', leafId: null, executionHostId: hostId },
    addresses: { orcaSessionIds: [sessionId], terminalHandles: [], paneKeys: [] }
  }
}

function message(id: string, from: string, to: string): HotelMailMessage {
  return {
    id,
    sequence: 1,
    type: 'status',
    from: { address: `orca_session_id:${from}` },
    to: { address: `orca_session_id:${to}` },
    subject: `subject ${id}`,
    body: `body ${id}`,
    storedAt: '2026-12-02T00:00:00.000Z'
  }
}

describe('hotel mail', () => {
  it('resolves parties on the storing host only and keeps direction', () => {
    const index = indexHotelResidentAddresses([
      resident('coordinator', 'local', 's-coord'),
      resident('worker', 'local', 's-work'),
      resident('remote-twin', 'runtime:env-1', 's-work')
    ])
    const sent = message('m1', 's-coord', 's-work')
    const from = resolveHotelMailParty('local', sent.from, index)
    const to = resolveHotelMailParty('local', sent.to, index)
    expect([from.residentKey, to.residentKey]).toEqual(['coordinator', 'worker'])
    expect(
      resolveHotelMailParty('runtime:env-1', { address: 'orca_session_id:s-coord' }, index)
    ).toEqual({ address: 'orca_session_id:s-coord', hostId: 'runtime:env-1' })
  })

  it('never matches a party placed elsewhere against a same-spelled local identity', () => {
    const index = indexHotelResidentAddresses([
      resident('local-term', 'local', 's-local'),
      resident('remote-worker', 'runtime:env-2', 's-remote')
    ])
    index.byHandle.set('local|term_x', 'local-term')
    index.byHandle.set('runtime:env-2|term_x', 'remote-worker')
    // Unplaced elsewhere: unresolved, though `term_x` is also a local handle.
    expect(resolveHotelMailParty('local', { address: 'term_x', elsewhere: true }, index)).toEqual({
      address: 'term_x',
      elsewhere: true
    })
    // This computer stored it and names the paired server and its handle: that resident.
    expect(
      resolveHotelMailParty(
        'local',
        {
          address: 'dispatch:d1',
          elsewhere: true,
          remote: { environmentId: 'env-2', handle: 'term_x' }
        },
        index
      )
    ).toEqual({
      address: 'dispatch:d1',
      elsewhere: true,
      hostId: 'runtime:env-2',
      residentKey: 'remote-worker'
    })
    // A paired host's own id for a server means nothing to this window: never resolved here.
    expect(
      resolveHotelMailParty(
        'runtime:env-2',
        {
          address: 'term_x',
          elsewhere: true,
          remote: { environmentId: 'env-9', handle: 'term_x' }
        },
        index
      ).residentKey
    ).toBeUndefined()
  })

  it('finds SSH residents in the local mailbox, where their mail is stored', () => {
    const sshResident = resident('ssh-agent', 'ssh:box', 's-ssh')
    const index = indexHotelResidentAddresses([
      {
        ...sshResident,
        addresses: { orcaSessionIds: [], terminalHandles: ['term_s'], paneKeys: ['t:l'] }
      }
    ])
    expect(
      resolveHotelMailParty(
        'local',
        { address: 'term_s', location: { kind: 'terminal', handle: 'term_s', paneKey: 't:l' } },
        index
      ).residentKey
    ).toBe('ssh-agent')
  })

  it('merges a second host’s copy that places the other end, and never counts it twice', () => {
    const msg = message('m1', 'a', 'b')
    const sender = { residentKey: 'sender', address: 'term_a', hostId: 'local' }
    const recipient = { residentKey: 'recipient', address: 'term_b', hostId: 'runtime:env-2' }
    let state = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: msg,
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: 0
    })
    state = addHotelMail(state, {
      hostId: 'runtime:env-2',
      message: msg,
      from: { address: 'term_a', elsewhere: true },
      to: recipient,
      now: 50
    })
    expect(state.exchanges.map((e) => [e.from.residentKey, e.to.residentKey, e.count])).toEqual([
      ['sender', 'recipient', 1]
    ])
    // A further copy with nothing new changes nothing.
    expect(
      addHotelMail(state, { hostId: 'local', message: msg, from: sender, to: recipient, now: 60 })
    ).toBe(state)
  })

  it('keeps a merged copy on its original expiry, into a new or an existing exchange', () => {
    const sender = { residentKey: 'sender', address: 'term_a', hostId: 'local' }
    const recipient = { residentKey: 'recipient', address: 'term_b', hostId: 'runtime:env-2' }
    const late = HOTEL_MAIL_EXCHANGE_TTL_MS - 1000
    // Into a new exchange: observed at 0, the complementary copy arrives at 11000.
    let fresh = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: message('m1', 'a', 'b'),
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: 0
    })
    fresh = addHotelMail(fresh, {
      hostId: 'runtime:env-2',
      message: message('m1', 'a', 'b'),
      from: { address: 'term_a', elsewhere: true },
      to: recipient,
      now: late
    })
    expect(fresh.exchanges.map((e) => [e.to.residentKey, e.firstSeenAt, e.lastSeenAt])).toEqual([
      ['recipient', 0, 0]
    ])
    expect(expireHotelMail(fresh, HOTEL_MAIL_EXCHANGE_TTL_MS).exchanges).toEqual([])

    // Into an existing exchange whose own traffic is older than the moved message: the exchange
    // lives exactly as long as the moved message's first observation allows, no longer.
    let merged = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: message('m0', 'a', 'b'),
      from: sender,
      to: recipient,
      now: 0
    })
    merged = addHotelMail(merged, {
      hostId: 'local',
      message: message('m1', 'a', 'b'),
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: 500
    })
    merged = addHotelMail(merged, {
      hostId: 'runtime:env-2',
      message: message('m1', 'a', 'b'),
      from: { address: 'term_a', elsewhere: true },
      to: recipient,
      now: late
    })
    expect(merged.exchanges.map((e) => [e.count, e.firstSeenAt, e.lastSeenAt])).toEqual([
      [2, 0, 500]
    ])
    expect(expireHotelMail(merged, HOTEL_MAIL_EXCHANGE_TTL_MS).exchanges).toHaveLength(1)
    expect(expireHotelMail(merged, HOTEL_MAIL_EXCHANGE_TTL_MS + 500).exchanges).toEqual([])

    // A holder left with older messages lives only as long as they do.
    let split = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: message('m0', 'a', 'b'),
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: 0
    })
    split = addHotelMail(split, {
      hostId: 'local',
      message: message('m1', 'a', 'b'),
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: 4000
    })
    split = addHotelMail(split, {
      hostId: 'runtime:env-2',
      message: message('m1', 'a', 'b'),
      from: { address: 'term_a', elsewhere: true },
      to: recipient,
      now: late
    })
    expect(split.exchanges.map((e) => [e.to.residentKey ?? null, e.lastSeenAt]).sort()).toEqual([
      [null, 0],
      ['recipient', 4000]
    ])
    expect(
      expireHotelMail(split, HOTEL_MAIL_EXCHANGE_TTL_MS).exchanges.map((e) => e.count)
    ).toEqual([1])
  })

  it('keeps unresolved same-spelled addresses on different hosts apart', () => {
    let state = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: message('m1', 'x', 'y'),
      from: { address: 'term_1', hostId: 'local' },
      to: { address: 'term_2', hostId: 'local' },
      now: 0
    })
    state = addHotelMail(state, {
      hostId: 'runtime:env-2',
      message: message('m2', 'x', 'y'),
      from: { address: 'term_1', hostId: 'runtime:env-2' },
      to: { address: 'term_2', hostId: 'runtime:env-2' },
      now: 0
    })
    expect(state.exchanges).toHaveLength(2)
  })

  it('counts a burst once per message, discards expired exchanges and never replays them', () => {
    const from = { residentKey: 'coordinator', address: 'orca_session_id:s-coord' }
    const to = { residentKey: 'worker', address: 'orca_session_id:s-work' }
    let state = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: message('m1', 's-coord', 's-work'),
      from,
      to,
      now: 0
    })
    state = addHotelMail(state, {
      hostId: 'local',
      message: message('m2', 's-coord', 's-work'),
      from,
      to,
      now: 100
    })
    // The same message seen from a second host is not a second message.
    state = addHotelMail(state, {
      hostId: 'runtime:env-1',
      message: message('m2', 's-coord', 's-work'),
      from,
      to,
      now: 200
    })
    expect(state.exchanges.map((e) => [e.from.residentKey, e.to.residentKey, e.count])).toEqual([
      ['coordinator', 'worker', 2]
    ])
    expect(state.exchanges[0].messages.map((m) => m.id)).toEqual(['m2', 'm1'])
    const expired = expireHotelMail(state, 100 + HOTEL_MAIL_EXCHANGE_TTL_MS)
    expect(expired.exchanges).toEqual([])
    const after = addHotelMail(expired, {
      hostId: 'local',
      message: message('m1', 's-coord', 's-work'),
      from,
      to,
      now: 100 + HOTEL_MAIL_EXCHANGE_TTL_MS
    })
    expect(after.exchanges).toEqual([])
  })

  it('places a complementary copy among the newest five by when it was first seen', () => {
    const sender = { residentKey: 'sender', address: 'term_a', hostId: 'local' }
    const recipient = { residentKey: 'recipient', address: 'term_b', hostId: 'runtime:env-2' }
    // m0 is first seen with only its sender placed, then five newer messages fill the exchange.
    let state = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: message('m0', 'a', 'b'),
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: 0
    })
    for (let i = 1; i <= 5; i += 1) {
      state = addHotelMail(state, {
        hostId: 'local',
        message: message(`m${i}`, 'a', 'b'),
        from: sender,
        to: recipient,
        now: i * 100
      })
    }
    // m0's second copy places its recipient, joining the same exchange: it is the oldest, so it is
    // the one left out, and the five newest stay shown.
    state = addHotelMail(state, {
      hostId: 'runtime:env-2',
      message: message('m0', 'a', 'b'),
      from: { address: 'term_a', elsewhere: true },
      to: recipient,
      now: 700
    })
    expect(state.exchanges).toHaveLength(1)
    expect(state.exchanges[0]?.count).toBe(6)
    expect(state.exchanges[0]?.messages.map((item) => item.id)).toEqual([
      'm5',
      'm4',
      'm3',
      'm2',
      'm1'
    ])
  })

  it('never moves an expired message into a live exchange, nor counts a held message twice', () => {
    const sender = { residentKey: 'sender', address: 'term_a', hostId: 'local' }
    const recipient = { residentKey: 'recipient', address: 'term_b', hostId: 'runtime:env-2' }
    let state = addHotelMail(EMPTY_HOTEL_MAIL, {
      hostId: 'local',
      message: message('old', 'a', 'b'),
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: 0
    })
    // A newer message keeps the holding exchange live past old's own time.
    state = addHotelMail(state, {
      hostId: 'local',
      message: message('newer', 'a', 'b'),
      from: sender,
      to: { address: 'term_b', elsewhere: true },
      now: HOTEL_MAIL_EXCHANGE_TTL_MS - 1
    })
    state = addHotelMail(state, {
      hostId: 'local',
      message: message('live', 'a', 'b'),
      from: sender,
      to: recipient,
      now: HOTEL_MAIL_EXCHANGE_TTL_MS
    })
    const late = addHotelMail(state, {
      hostId: 'runtime:env-2',
      message: message('old', 'a', 'b'),
      from: { address: 'term_a', elsewhere: true },
      to: recipient,
      now: HOTEL_MAIL_EXCHANGE_TTL_MS + 1
    })
    expect(late).toBe(state)
    // The id history forgot a message a live exchange still holds: the exchange still knows it.
    const forgetful = { ...state, seenIds: state.seenIds.filter((id) => id !== 'live') }
    const repeated = addHotelMail(forgetful, {
      hostId: 'runtime:env-2',
      message: message('live', 'a', 'b'),
      from: sender,
      to: recipient,
      now: HOTEL_MAIL_EXCHANGE_TTL_MS + 2
    })
    expect(repeated).toBe(forgetful)
  })
})
