import { createPublicKey, verify } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createOwnerKey, proveOwner } from './owner-key-file'

const root = vi.hoisted(() => ({ path: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => root.path
}))
// The system's sealing needs a running app; base64 keeps the round trip visible.
vi.mock('../organisation-secrets/secret-sealing', () => ({
  sealSecret: async (scope: { orgId: string }, value: string) =>
    Buffer.from(`${scope.orgId}|${value}`).toString('base64'),
  openSecret: async (scope: { orgId: string }, sealed: string) => {
    const [owner, value] = Buffer.from(sealed, 'base64').toString().split('|')
    if (owner !== scope.orgId) {
      throw new Error('sealed for another computer')
    }
    return value
  }
}))

afterEach(() => rmSync(root.path, { recursive: true, force: true }))

it('signs exactly what the engine checks, with the newest key of that computer', async () => {
  root.path = mkdtempSync(join(tmpdir(), 'quibo-owner-key-'))
  expect(await proveOwner('m1')).toBeNull()

  const replaced = await createOwnerKey('m1')
  await createOwnerKey('m2')
  const current = await createOwnerKey('m1')
  const proof = await proveOwner('m1')

  const signedBy = (publicKey: string) =>
    verify(
      null,
      Buffer.from(`["quibo-run-agents-off",1,"m1","${proof?.issuedAt}"]`),
      createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(proof?.signature ?? '', 'base64')
    )
  expect(signedBy(current)).toBe(true)
  expect(signedBy(replaced)).toBe(false)
  expect(
    Object.keys(JSON.parse(readFileSync(join(root.path, 'quibo-owner-keys.json'), 'utf8')))
  ).toEqual(['m1', 'm2'])
})
