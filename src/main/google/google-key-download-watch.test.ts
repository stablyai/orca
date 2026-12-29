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
  const savedAt = new Date('2026-12-28T10:00:00.500Z')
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

// Lost key: HFS+ and FAT32 cut file times, so a new key looks older than the wait.
it('takes a key whose time was cut to whole seconds, but no older one', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-google-keys-'))
  const startedAt = Date.parse('2026-12-28T10:00:01.900Z')
  try {
    for (const [name, time] of [
      ['old', '2026-12-28T09:59:59.000Z'],
      ['old-exact', '2026-12-28T10:00:01.500Z'],
      ['new', '2026-12-28T10:00:00.000Z']
    ]) {
      const file = join(folder, `client_secret_${name}.json`)
      writeFileSync(file, name)
      utimesSync(file, new Date(time), new Date(time))
    }
    const key = await watchFolderForGoogleKey(folder, new AbortController().signal, startedAt)
    expect(key).toMatchObject({ ok: true, text: 'new' })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
