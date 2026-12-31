import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { createOwnerControlKey } from './owner-control-key'

// Regression: a kept hash the host cannot match would refuse every copied key.
it('keeps the SHA-256 of the key the owner is given', async () => {
  const { key, hash } = await createOwnerControlKey()
  expect(key).toMatch(/^[0-9a-f]{64}$/)
  expect(hash).toBe(createHash('sha256').update(key).digest('hex'))
})
