// A row-change server's snapshot reads come from its own row deltas: a notice moves only the changed
// rows across the link, exact and coarse rows never mix, and a delta that does not rebuild costs one full read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

  it('never answers a plain reader with coarse rows or applies a delta to exact rows', async () => {
    const server = relayedServer({ rowChanges: true })
    server.hold()
    const both = Promise.all([server.read(true), server.read(false)])
    await vi.advanceTimersByTimeAsync(0)
    server.release()
    const [coarse, exact] = await both
    expect(server.sent).toHaveLength(2)
    expect(coarse[0]).toMatchObject({ preview: '' })
    expect(exact[0]).toMatchObject({ preview: 'live tail' })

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
    ['another base', (reply: Record<string, unknown>) => ({ ...reply, baseSnapshotId: 'other' })]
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
