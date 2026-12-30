// A row-change server's snapshot reads come from its own row deltas: a notice moves only the changed
// rows across the link, exact and coarse rows never mix, one fetch per notice serves plain and snapshot phones,
// and a delta that does not rebuild or parse costs one full read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { relayedServer } from './relayed-row-delta-server.test-fixture'

describe('relayed server row deltas', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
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
    expect(server.serverRows.cached('env-1', '1\0rt-1')?.rows[3]).toMatchObject({
      preview: 'live tail'
    })
  })

  it('drops a reply that lands after the entry it was sent against was replaced', async () => {
    const server = relayedServer({ rowChanges: true })
    const host = server.describe()
    await server.serverRows.refresh('env-1', host, 'coarse')
    expect(server.serverRows.cached('env-1', '1\0rt-1', 'coarse')?.rows).toHaveLength(20)

    server.hold()
    const late = server.serverRows.refresh('env-1', host, 'coarse')
    // The server leaves the desktop's list and comes back while that read is out.
    server.setListed(false)
    await server.serverRows.sync()
    server.setListed(true)
    server.release()
    await late
    expect(server.serverRows.cached('env-1', '1\0rt-1', 'coarse')).toBeNull()
  })
})
