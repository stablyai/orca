import { mkdtemp, rm } from 'node:fs/promises'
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
