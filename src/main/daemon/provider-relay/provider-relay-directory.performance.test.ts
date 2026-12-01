// Perf contract: the first relay spawn after a daemon replacement doesn't wait for dead daemons'
// spools to be deleted. At N and 10N leftovers the directory is ready while every delete is
// still held, deletes run a fixed few at a time, and all of them finish; live owners' stay.
import type * as fsPromises from 'node:fs/promises'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const gate = vi.hoisted(() => {
  const held: (() => void)[] = []
  return { held, inFlight: 0, peak: 0 }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return {
    ...actual,
    unlink: async (path: string) => {
      gate.inFlight += 1
      gate.peak = Math.max(gate.peak, gate.inFlight)
      await new Promise<void>((resolve) => gate.held.push(resolve))
      gate.inFlight -= 1
      return actual.unlink(path)
    }
  }
})

// No process can have this pid, so its spools are provably orphaned.
const DEAD_OWNER = 2_147_483_646
const spool = (owner: number, index: number) =>
  `r-${owner}-${index.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000.ndjson`

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it.skipIf(process.platform === 'win32')(
  'readies the directory before N and 10N dead spools are deleted',
  async () => {
    const { prepareProviderRelayDirectory } = await import('./provider-relay-directory')
    for (const count of [100, 1_000]) {
      gate.peak = 0
      const runtimeDir = await mkdtemp(join(tmpdir(), 'relay-dir-'))
      roots.push(runtimeDir)
      const first = await prepareProviderRelayDirectory(runtimeDir)
      await first.swept
      const dir = first.directory
      await Promise.all(
        Array.from({ length: count }, (_, index) =>
          writeFile(join(dir, spool(DEAD_OWNER, index)), '')
        )
      )
      const live = [spool(process.pid, 0), spool(process.ppid, 0)]
      await Promise.all(live.map((name) => writeFile(join(dir, name), '')))

      // Ready (so a spawn can proceed) while no delete has been let through.
      const prepared = await prepareProviderRelayDirectory(runtimeDir)
      expect(gate.held.length).toBeLessThanOrEqual(8)
      let swept = false
      void prepared.swept.then(() => {
        swept = true
      })
      while (!swept) {
        gate.held.splice(0).forEach((release) => release())
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      expect(gate.peak).toBe(8)
      expect((await readdir(dir)).filter((name) => name.endsWith('.ndjson')).sort()).toEqual(
        live.sort()
      )
    }
  }
)
