import { describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RexPrivateJournal } from './rex-private-journal'
import { acquireRexRecoveryClaim } from './rex-recovery-claim'

describe.skipIf(process.platform === 'win32')('Rex exclusive recovery claim', () => {
  it('never displaces a live owner and releases only its own claim', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-claim-'))
    try {
      const a = new RexPrivateJournal(dir),
        b = new RexPrivateJournal(dir)
      const release = await acquireRexRecoveryClaim(a, 'test.json')
      expect(release).not.toBeNull()
      expect(await acquireRexRecoveryClaim(b, 'test.json')).toBeNull()
      await release!(false)
      const next = await acquireRexRecoveryClaim(b, 'test.json')
      expect(next).not.toBeNull()
      await next!(false)
      expect(await a.listNames()).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('rejects a delayed contender after its predecessor path has been replaced', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-claim-replaced-'))
    try {
      const child = spawn(process.execPath, ['-e', 'process.exit(0)'])
      const pid = child.pid
      if (!pid) {
        throw new Error('No child PID')
      }
      await once(child, 'exit')
      const journal = new RexPrivateJournal(dir)
      const other = new RexPrivateJournal(dir)
      await journal.publish('test.json', { ownerPid: pid })
      const original = journal.publish.bind(journal)
      const gate = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      vi.spyOn(journal, 'publish').mockImplementation(async (name, owner) => {
        reached.resolve()
        await gate.promise
        return original(name, owner)
      })
      const delayed = acquireRexRecoveryClaim(journal, 'test.json')
      await reached.promise
      // Simulate removal only after the protected record settled; a fresh holder now occupies the path.
      await other.remove('test.json')
      const current = await acquireRexRecoveryClaim(other, 'test.json')
      expect(current).not.toBeNull()
      gate.resolve()
      expect(await delayed).toBeNull()
      expect(await other.listNames()).toEqual(['test.json'])
      expect(await acquireRexRecoveryClaim(other, 'test.json')).toBeNull()
      await current!(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('admits one successor of a dead owner and does not accumulate ordinary retries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-claim-dead-'))
    try {
      const child = spawn(process.execPath, ['-e', 'process.exit(0)'])
      const pid = child.pid
      if (!pid) {
        throw new Error('No child PID')
      }
      await once(child, 'exit')
      const journal = new RexPrivateJournal(dir)
      await journal.publish('test.json', { ownerPid: pid })
      for (let i = 0; i < 4; i++) {
        const contenders = await Promise.all(
          Array.from({ length: 8 }, () =>
            acquireRexRecoveryClaim(new RexPrivateJournal(dir), 'test.json')
          )
        )
        const winners = contenders.filter((release) => release !== null)
        expect(winners).toHaveLength(1)
        expect(await journal.listNames()).toHaveLength(2)
        await winners[0](false)
        expect(await journal.listNames()).toEqual(['test.json'])
      }
      const release = await acquireRexRecoveryClaim(journal, 'test.json')
      expect(release).not.toBeNull()
      await release!(true)
      expect(await journal.listNames()).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
