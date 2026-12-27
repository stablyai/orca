import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readOrCreateBrowserHostClientId } from './browser-host-client-identity'

it('repairs missing or corrupt identities but preserves oversized and newer files across launches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-host-identity-'))
  try {
    const file = join(dir, 'browser-host-client-identity.json')
    const read = () => readOrCreateBrowserHostClientId(dir)
    const first = await read()
    expect(await read()).toBe(first)
    for (const raw of [
      '{corrupt',
      '[]',
      '{"version":"1","browserHostClientId":"invalid"}',
      '{"version":1}',
      '{"version":1,"browserHostClientId":""}',
      JSON.stringify({ version: 1, browserHostClientId: 'x'.repeat(257) })
    ]) {
      await writeFile(file, raw)
      const repaired = await read()
      expect(repaired).toMatch(/^[0-9a-f-]{36}$/)
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
        version: 1,
        browserHostClientId: repaired
      })
      expect(await read()).toBe(repaired)
    }
    for (const raw of [' '.repeat(64 * 1024), '{"version":2,"browserHostClientId":"future"}']) {
      await writeFile(file, raw)
      expect(await read()).toMatch(/^[0-9a-f-]{36}$/)
      expect(await readFile(file, 'utf8')).toBe(raw)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
