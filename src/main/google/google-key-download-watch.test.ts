import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { watchFolderForGoogleKey } from './google-key-download-watch'

// Lost key: the wait ends with the first file, and the second one has the same time.
it('takes both of two keys saved at the same moment when the wait starts again', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-google-keys-'))
  const { signal } = new AbortController()
  const taken = new Set<string>()
  const savedAt = new Date()
  try {
    for (const name of ['a', 'b']) {
      const file = join(folder, `client_secret_${name}.json`)
      writeFileSync(file, name)
      utimesSync(file, savedAt, savedAt)
    }
    const first = await watchFolderForGoogleKey(folder, signal, savedAt.getTime() - 1, taken)
    const second = await watchFolderForGoogleKey(folder, signal, savedAt.getTime(), taken)
    expect([first, second].map((key) => key.ok && key.text).sort()).toEqual(['a', 'b'])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
