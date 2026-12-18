import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acquireStreamLease } from './android-stream-lease'

it('admits one stale lease successor and protects it from the previous owner’s release', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-lease-'))
  const directory = join(root, 'phone.lock')
  const acquire = () => acquireStreamLease(directory, () => {})
  await mkdir(directory)
  await expect(acquire()).rejects.toThrow('Another Orca instance')
  await utimes(directory, 0, 0)
  const previous = await acquire()
  try {
    await utimes(directory, 0, 0)
    const attempts = await Promise.allSettled([acquire(), acquire(), acquire()])
    const owners = attempts.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : []
    )
    try {
      expect(owners).toHaveLength(1)
      await previous()
      await expect(acquire()).rejects.toThrow('Another Orca instance')
    } finally {
      await Promise.all(owners.map((release) => release()))
    }
    const reconnect = await acquire()
    await reconnect()
  } finally {
    await previous()
    await rm(root, { recursive: true, force: true })
  }
})
