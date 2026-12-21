// A row-change server's snapshot reads come from its own row deltas: a notice moves only the changed
// rows across the link, exact and coarse rows never mix, one fetch per notice serves plain and snapshot phones,
// and a delta that does not rebuild or parse costs one full read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLAIN_POLL_WINDOW_MS } from './mobile-relay-host-rows-announcer'
import { relayedServer } from './relayed-row-delta-server.test-fixture'

describe('relayed server row deltas', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('moves only the changed row across the link and reuses every other row object', async () => {
    const server = relayedServer({ rowChanges: true, rows: 50 })
    const first = await server.read(true)
    expect(server.sent.at(-1)).toEqual({
      params: expect.objectContaining({ afterSnapshotId: null, acceptRowDelta: true }),
      literalRows: 50
    })

    // A notice with nothing changed in the coarse rows is answered unchanged.
    const quiet = await server.read(true)
    expect(server.sent.at(-1)?.literalRows).toBe(0)
    expect(quiet.every((entry, at) => entry === first[at])).toBe(true)

    server.setState(7, 'working')
    const second = await server.read(true)
    expect(server.sent.at(-1)).toEqual({
      params: expect.objectContaining({ afterSnapshotId: 's0', acceptRowDelta: true }),
      literalRows: 1
    })
    expect(second[7]).toMatchObject({ agents: [{ state: 'working' }] })
    expect(second.filter((entry, at) => entry !== first[at])).toEqual([second[7]])
  })

  it('serves a snapshot phone beside a plain phone from one exact fetch, coarsened for it', async () => {
    const server = relayedServer({ rowChanges: true, watched: true })
    await server.read(false, 'old-phone')
    const before = server.sent.length
    server.hold()
    const both = Promise.all([server.read(true, 'new-phone'), server.read(false, 'old-phone')])
    await vi.advanceTimersByTimeAsync(0)
    server.release()
    const [coarse, exact] = await both
    expect(server.sent).toHaveLength(before + 1)
    expect(server.sent.at(-1)?.params).not.toHaveProperty('acceptRowDelta')
    expect(coarse[0]).toMatchObject({ preview: '' })
    expect(exact[0]).toMatchObject({ preview: 'live tail' })
  })

  it.each([
    ['the plain phone', false],
    ['the snapshot phone', true]
  ])('fetches once per notice for both phones when %s reads first', async (_first, poll) => {
    const server = relayedServer({ rowChanges: true, watched: true })
    await server.read(false, 'old-phone')
    await server.read(true, 'new-phone')
    server.watch().onChange({ catalog: false })
    vi.advanceTimersByTime(1)
    const before = server.sent.length
    for (let notice = 0; notice < 10; notice += 1) {
      server.setState(notice, 'working')
      server.watch().onRowsChanged?.()
      vi.advanceTimersByTime(1)
      const first = await server.read(poll, poll ? 'new-phone' : 'old-phone')
      const second = await server.read(!poll, poll ? 'old-phone' : 'new-phone')
      const [coarse, exact] = poll ? [first, second] : [second, first]
      expect(coarse[notice]).toMatchObject({ preview: '', agents: [{ state: 'working' }] })
      expect(exact[notice]).toMatchObject({ preview: 'live tail', agents: [{ state: 'working' }] })
    }
    expect(server.sent.length - before).toBe(10)

    // Once the plain phone leaves and its poll window passes, the snapshot phone reads row deltas again.
    server.catalog.releaseRowHolds('old-phone')
    vi.advanceTimersByTime(PLAIN_POLL_WINDOW_MS)
    for (const index of [12, 13]) {
      server.setState(index, 'working')
      server.watch().onRowsChanged?.()
      vi.advanceTimersByTime(1)
      await server.read(true, 'new-phone')
    }
    expect(server.sent.at(-1)).toEqual({
      params: expect.objectContaining({ acceptRowDelta: true }),
      literalRows: 1
    })
  })

  it.each([
    ['the polling plain phone', false],
    ['the snapshot phone', true]
  ])(
    'fetches once per notice beside a plain phone without row notices when %s reads first',
    async (_first, poll) => {
      const server = relayedServer({ rowChanges: true, watched: true })
      await server.read(true, 'new-phone')
      await server.read(false, null)
      server.watch().onChange({ catalog: false })
      vi.advanceTimersByTime(1)
      const before = server.sent.length
      for (let notice = 0; notice < 10; notice += 1) {
        server.setState(notice, 'working')
        server.watch().onRowsChanged?.()
        vi.advanceTimersByTime(1)
        const first = await server.read(poll, poll ? 'new-phone' : null)
        const second = await server.read(!poll, poll ? null : 'new-phone')
        const [coarse, exact] = poll ? [first, second] : [second, first]
        expect(coarse[notice]).toMatchObject({ preview: '', agents: [{ state: 'working' }] })
        expect(exact[notice]).toMatchObject({ preview: 'live tail' })
      }
      expect(server.sent.length - before).toBe(10)
    }
  )

  it('keeps a polling plain phone counted after the last watch closes', async () => {
    const server = relayedServer({ rowChanges: true, watched: true })
    await server.read(true, 'new-phone')
    await server.read(false, null)
    server.catalog.releaseRowHolds('new-phone')
    // Back before the plain phone's next poll: one exact read still serves both.
    await server.read(true, 'new-phone')
    expect(server.sent.at(-1)?.params).not.toHaveProperty('acceptRowDelta')
  })

  it('costs one extra fetch when a plain phone arrives during a snapshot fetch', async () => {
    const server = relayedServer({ rowChanges: true, watched: true })
    await server.read(true, 'new-phone')
    server.watch().onChange({ catalog: false })
    vi.advanceTimersByTime(1)
    server.setState(1, 'working')
    server.watch().onRowsChanged?.()
    vi.advanceTimersByTime(1)
    const before = server.sent.length
    server.hold()
    const coarse = server.read(true, 'new-phone')
    await vi.advanceTimersByTimeAsync(0)
    // Coarse rows can't answer an exact read, so the arriving plain phone fetches once more.
    const exact = server.read(false, 'old-phone')
    await vi.advanceTimersByTimeAsync(0)
    server.release()
    await Promise.all([coarse, exact])
    expect(server.sent.length - before).toBe(2)

    server.setState(2, 'working')
    server.watch().onRowsChanged?.()
    vi.advanceTimersByTime(1)
    await server.read(true, 'new-phone')
    await server.read(false, 'old-phone')
    expect(server.sent.length - before).toBe(3)
  })

  it('never steps a snapshot phone back to older coarse rows when a read fails', async () => {
    const server = relayedServer({ rowChanges: true, watched: true })
    await server.read(true, 'new-phone')
    await server.read(false, 'old-phone')
    server.setState(5, 'working')
    // Read beside the plain phone: exact rows, newer than the coarse ones.
    expect((await server.read(true, 'new-phone'))[5]).toMatchObject({
      agents: [{ state: 'working' }]
    })

    server.catalog.releaseRowHolds('old-phone')
    server.setFailing(true)
    const rows = await server.read(true, 'new-phone')
    expect(rows[5]).toMatchObject({ preview: '', agents: [{ state: 'working' }] })
  })

  it('never applies a delta to exact rows or an exact read to the coarse base', async () => {
    const server = relayedServer({ rowChanges: true })
    await server.read(true)
    // An exact read in between leaves the coarse base intact, so the next snapshot read is a delta.
    server.setState(3, 'working')
    expect((await server.read(false))[3]).toMatchObject({ preview: 'live tail' })
    const next = await server.read(true)
    expect(server.sent.at(-1)).toEqual({
      params: expect.objectContaining({ afterSnapshotId: 's0' }),
      literalRows: 1
    })
    expect(next[3]).toMatchObject({ preview: '', agents: [{ state: 'working' }] })
    expect(server.serverRows.rows('env-1', '1\0rt-1')?.[3]).toMatchObject({ preview: 'live tail' })
  })

  it.each([
    [
      'an out-of-range index',
      (reply: Record<string, unknown>) => ({ ...reply, rowsFromBase: [999] })
    ],
    ['another base', (reply: Record<string, unknown>) => ({ ...reply, baseSnapshotId: 'other' })],
    [
      'rows that do not parse',
      (reply: Record<string, unknown>) => ({ ...reply, rowsFromBase: 'x' })
    ]
  ])('reads in full once when a delta names %s', async (_case, tamper) => {
    const server = relayedServer({ rowChanges: true })
    await server.read(true)
    server.setState(4, 'working')
    server.tamperNextDelta(tamper)
    const rows = await server.read(true)
    expect(server.sent.slice(-2).map(({ params }) => params.afterSnapshotId)).toEqual(['s0', null])
    expect(rows).toHaveLength(20)
    expect(rows[4]).toMatchObject({ agents: [{ state: 'working' }] })
  })

  it('drops a reply that lands after the entry it was sent against was replaced', async () => {
    const server = relayedServer({ rowChanges: true })
    const host = server.describe()
    await server.serverRows.refresh('env-1', host, 'coarse')
    expect(server.serverRows.rows('env-1', '1\0rt-1', 'coarse')).toHaveLength(20)

    server.hold()
    const late = server.serverRows.refresh('env-1', host, 'coarse')
    // The server leaves the desktop's list and comes back while that read is out.
    server.setListed(false)
    await server.serverRows.sync()
    server.setListed(true)
    server.release()
    await late
    expect(server.serverRows.rows('env-1', '1\0rt-1', 'coarse')).toBeNull()
  })

  it('sends snapshot params only to servers that announce row changes', async () => {
    const legacy = relayedServer({ rowChanges: false })
    const rows = await legacy.read(true)
    expect(legacy.sent.at(-1)?.params).toEqual({
      limit: 10_000,
      supportsWorktreeVisibilitySourceDefaults: true
    })
    // The desktop still coarsens an older server's rows for snapshot pollers.
    expect(rows[0]).toMatchObject({ preview: '' })

    const current = relayedServer({ rowChanges: true })
    await current.read(true)
    expect(current.sent.at(-1)?.params).toMatchObject({ acceptRowDelta: true })
  })
})
