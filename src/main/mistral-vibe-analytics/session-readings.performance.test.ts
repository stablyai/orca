import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installVibeHistoryFixture } from '../mistral-vibe/vibe-history-reader.test-fixture'
import { readVibeSessionReadings } from './session-readings'

// PR #62274 reopened every log store on each refresh even though CURRENT never moved.
it.skipIf(process.platform === 'win32')(
  'only launches a reader for a changed native store',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'vibe-projection-cache-'))
    const directory = (id: string) => join(root, 'logs', 'session', 'unified', id)
    try {
      const launches = await installVibeHistoryFixture(root)
      vi.stubEnv('PATH', root + delimiter + process.env.PATH)
      for (const id of ['one', 'two']) {
        await mkdir(directory(id), { recursive: true })
        await writeFile(
          join(directory(id), 'CURRENT'),
          JSON.stringify({
            layout: 'log',
            store_format: 'mistral.vibe.unified-session-store/v1',
            session_id: id
          })
        )
        await writeFile(join(directory(id), 'usage'), '12')
      }
      const scan = async () =>
        [...(await readVibeSessionReadings([root], undefined, root)).readings.values()]
          .map((row) => row.event.totalTokens)
          .sort()
      const started = async () =>
        (await readFile(launches, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).sessionId)
      expect(await scan()).toEqual([12, 12])
      expect((await started()).sort()).toEqual(['one', 'two'])
      expect(await scan()).toEqual([12, 12])
      expect(await started()).toHaveLength(2)
      const changed = join(directory('two'), 'usage')
      const before = await stat(changed)
      await writeFile(changed, '18')
      await utimes(changed, before.atime, before.mtime)
      expect(await scan()).toEqual([12, 18])
      expect((await started()).slice(2)).toEqual(['two'])
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  }
)
