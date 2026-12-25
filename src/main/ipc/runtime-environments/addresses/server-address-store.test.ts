import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { saveServerAddresses } from './server-address-store'

const disk = vi.hoisted(() => ({ failures: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  const readFile = (...args: Parameters<typeof fs.readFile>) =>
    disk.failures-- > 0
      ? Promise.reject(Object.assign(new Error('EMFILE'), { code: 'EMFILE' }))
      : fs.readFile(...args)
  return { ...fs, default: { ...fs, readFile }, readFile }
})
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [{ id: 'one' }, { id: 'two' }]
}))

it('leaves the other servers’ addresses alone when the file cannot be read', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-server-addresses-'))
  const path = join(userDataPath, 'orca-environment-addresses.json')
  const entry = {
    hostPublicKeyB64: 'key',
    pairedEndpoint: 'wss://orca.example.com',
    addresses: [{ id: 'paired' }],
    pinnedId: 'paired'
  }
  writeFileSync(path, JSON.stringify({ version: 1, servers: { one: entry } }))
  try {
    disk.failures = Infinity
    await expect(saveServerAddresses(userDataPath, 'two', entry)).rejects.toThrow('EMFILE')
    disk.failures = 1
    await saveServerAddresses(userDataPath, 'two', entry)
    expect(JSON.parse(readFileSync(path, 'utf8')).servers).toEqual({ one: entry, two: entry })
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
