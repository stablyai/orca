import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { RELAY_REVOKE_OUTBOX_FILENAME } from '../../rpc/server/pairing/mobile-pairing-files'
import { RelayRevokeOutbox } from './relay-revoke-outbox'

it('merges late cleanup and acknowledgments with sibling revokes under the writer lock', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-outbox-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const a = new RelayRevokeOutbox(dir)
  const b = new RelayRevokeOutbox(dir)
  const binding = { relayHostId: 'host', ownerIdentityKey: 'owner', relayDeviceId: 'first' }
  const first = b.enqueue(binding)
  const late = a.enqueue({ ...binding, relayDeviceId: 'late' })
  const pending = () => new RelayRevokeOutbox(dir).pendingFor('owner', 'host')
  expect(pending()).toEqual([first, late])
  expect(a.enqueue(binding)).toEqual(first)

  const lock = new DatabaseSync(join(dir, `${RELAY_REVOKE_OUTBOX_FILENAME}.lock`))
  let removal: Promise<void>
  try {
    lock.exec('BEGIN IMMEDIATE')
    removal = b.remove(first.reqId)
    expect(pending()).toEqual([first, late])
  } finally {
    lock.close()
  }
  const newest = a.enqueue({ ...binding, relayDeviceId: 'newest' })
  await removal
  expect(pending()).toEqual([late, newest])
})

// A crash-truncated outbox used to make every enqueue throw, on each retry and after a restart.
it.each(['{"truncated', '{}'])(
  'an unparseable outbox does not block a revoke or QR rotation (%j)',
  async (damaged) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-outbox-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, RELAY_REVOKE_OUTBOX_FILENAME)
    await writeFile(path, damaged)
    const outbox = new RelayRevokeOutbox(dir)
    const binding = { relayHostId: 'host', ownerIdentityKey: 'owner', relayDeviceId: 'revoked' }
    const copies = async () => (await readdir(dir)).filter((name) => name.includes('.corrupt-'))

    // A demand read answers empty and leaves the file alone.
    expect(outbox.pendingFor('owner', 'host')).toEqual([])
    expect(await copies()).toEqual([])

    // A revoke and a QR rotation both queue their Relay cleanup through enqueue.
    const revoked = outbox.enqueue(binding)
    const rotated = outbox.enqueue({ ...binding, relayDeviceId: 'rotated' })

    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual([revoked, rotated])
    expect(outbox.pendingFor('owner', 'host')).toEqual([revoked, rotated])
    // Set aside once, text intact, so it can still be recovered by hand.
    const [copy, ...more] = await copies()
    expect(more).toEqual([])
    expect(await readFile(join(dir, copy!), 'utf8')).toBe(damaged)
  }
)
