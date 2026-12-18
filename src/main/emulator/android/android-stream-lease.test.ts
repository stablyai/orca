import fs, { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { acquireStreamLease, STREAM_LOCK_STALE_MS } from './android-stream-lease'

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

it('rejects a delayed marker write into a successor’s replacement directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-lease-'))
  const directory = join(root, 'phone.lock')
  const acquire = () => acquireStreamLease(directory, () => {})
  const lost = vi.fn()
  const write = fs.writeFile
  let successor: Awaited<ReturnType<typeof acquire>> | undefined
  const marker = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (...args) => {
    await utimes(directory, 0, 0)
    successor = await acquireStreamLease(directory, lost)
    await write(...args)
  })
  vi.useFakeTimers()
  try {
    await mkdir(directory)
    await utimes(directory, 0, 0)
    await expect(acquire()).rejects.toThrow('Another Orca instance')
    expect(successor).toBeDefined()
    // Simulate a delayed contender changing the directory outside the mtime tolerance.
    await utimes(directory, 0, 0)
    await vi.advanceTimersByTimeAsync(STREAM_LOCK_STALE_MS / 3)
    await vi.waitFor(async () => expect((await fs.stat(directory)).mtimeMs).toBeGreaterThan(0))
    expect(lost).not.toHaveBeenCalled()
    await successor?.assertOwned()
    await expect(acquire()).rejects.toThrow('Another Orca instance')
  } finally {
    marker.mockRestore()
    vi.useRealTimers()
    await successor?.()
    await rm(root, { recursive: true, force: true })
  }
})

it('allows an immediate retry when marker creation fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-lease-'))
  const directory = join(root, 'phone.lock')
  const marker = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(new Error('EMFILE'))
  try {
    await expect(acquireStreamLease(directory, () => {})).rejects.toThrow('EMFILE')
    const release = await acquireStreamLease(directory, () => {})
    await release()
  } finally {
    marker.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
