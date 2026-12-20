import type * as Fs from 'node:fs/promises'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { createLocalAdminFingerprintVerifier } from './repo-worktree-admin-fingerprint'

const io = vi.hoisted(() => ({
  linked: false,
  failed: false,
  pending: 0,
  gate: Promise.withResolvers<void>()
}))

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof Fs>()),
  readdir: async () =>
    io.linked ? ['a', 'b'].map((name) => ({ name, isDirectory: () => true })) : [],
  stat: async (file: string) => {
    if (!io.linked && path.basename(file) === 'packed-refs') {
      io.failed = true
      throw new Error('unavailable')
    }
    return { isDirectory: () => true }
  },
  readFile: async (file: string) => {
    if (file.endsWith(path.join('b', 'gitdir'))) {
      io.failed = true
      throw new Error('unavailable')
    }
    if (file.endsWith(io.linked ? path.join('a', 'gitdir') : 'HEAD')) {
      io.pending++
      await io.gate.promise
      io.pending--
    }
    return path.basename(file) === 'commondir' ? '' : Buffer.from('value')
  }
}))

it.each(['root', 'linked'])(
  'retains the %s probe while the sibling of a failed read is pending',
  async (kind) => {
    io.linked = kind === 'linked'
    io.failed = false
    io.gate = Promise.withResolvers<void>()
    const verifier = createLocalAdminFingerprintVerifier({ id: kind, path: 'example' })
    const first = verifier.probe()
    try {
      // Let the failing sibling unwind before checking that the first read still owns the probe.
      await setImmediate()
      expect(io.failed).toBe(true)
      expect(io.pending).toBe(1)
      expect(verifier.probe()).toBe(first)
    } finally {
      io.gate.resolve()
      await first
    }
    expect(await first).toEqual({ fingerprint: null })
    const retry = verifier.probe()
    expect(retry).not.toBe(first)
    await retry
  }
)
