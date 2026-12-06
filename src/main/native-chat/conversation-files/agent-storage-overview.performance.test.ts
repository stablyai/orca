import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { inspectAgentStorage } from './agent-storage-overview'

// PR 42410: a large scratch tree exhausted the profile scan before later storage groups.
it('budgets a large storage group without starving later folders or database files', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const root = await mkdtemp(join(tmpdir(), 'orca-storage-budget-'))
  try {
    await mkdir(join(root, 'chat-scratch'))
    await mkdir(join(root, 'chat-temporary'))
    await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        writeFile(join(root, 'chat-scratch', String(index)), 'cache')
      )
    )
    await writeFile(join(root, 'chat-temporary', 'output'), 'temporary data')
    await writeFile(join(root, 'agent-session-domain.db'), 'journal')
    const result = await inspectAgentStorage(root, undefined, { maxEntries: 16 })
    expect(result.partial).toBe(true)
    expect(result.scannedEntries).toBeLessThanOrEqual(16)
    expect(result.entries.map((entry) => entry.name).sort()).toEqual([
      'agent-session-domain.db',
      'chat-scratch',
      'chat-temporary'
    ])
    expect(
      result.entries.find((entry) => entry.name === 'chat-scratch')?.skippedEntries
    ).toBeGreaterThan(0)
    expect(result.entries.find((entry) => entry.name === 'chat-temporary')).toMatchObject({
      skippedEntries: 0
    })
    expect(
      result.entries.find((entry) => entry.name === 'agent-session-domain.db')?.referencedBytes
    ).toBeGreaterThan(0)
    expect(
      result.entries.find((entry) => entry.name === 'chat-temporary')?.referencedBytes
    ).toBeGreaterThan(0)
  } finally {
    clock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
