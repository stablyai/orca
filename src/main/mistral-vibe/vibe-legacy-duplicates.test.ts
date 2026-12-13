import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { clearVibeLegacyImportCache, isVibeLegacySessionImported } from './vibe-legacy-duplicates'

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'retries only a refused import summary, and sees it on the very next lookup once readable',
  async () => {
    const save = await mkdtemp(join(tmpdir(), 'orca-vibe-imports-'))
    const summary = (name: string) => join(save, 'unified', name, 'listing-summary.json')
    try {
      for (const [name, id] of [
        ['healthy', 'legacy-healthy'],
        ['refused', 'legacy-refused']
      ]) {
        await mkdir(join(save, 'unified', name), { recursive: true })
        await writeFile(
          summary(name),
          JSON.stringify({
            entry: { import_provenance: { source: { backend: 'legacy', session_id: id } } }
          })
        )
      }
      await chmod(summary('refused'), 0)
      clearVibeLegacyImportCache()
      const row = join(save, 'session_20250304_100000_aaaaaaaa')
      expect(await isVibeLegacySessionImported(row, 'legacy-healthy')).toBe(true)
      expect(await isVibeLegacySessionImported(row, 'legacy-refused')).toBe(false)

      // Repaired with no time passing; the healthy summary, now unreadable, must not be reopened.
      await chmod(summary('refused'), 0o644)
      await chmod(summary('healthy'), 0)
      expect(await isVibeLegacySessionImported(row, 'legacy-refused')).toBe(true)
      expect(await isVibeLegacySessionImported(row, 'legacy-healthy')).toBe(true)
    } finally {
      await chmod(summary('healthy'), 0o644).catch(() => undefined)
      clearVibeLegacyImportCache()
      await rm(save, { recursive: true, force: true })
    }
  }
)
