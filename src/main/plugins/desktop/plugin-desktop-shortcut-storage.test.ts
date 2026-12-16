import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { readDesktopShortcuts, removeDesktopShortcuts } from './plugin-desktop-shortcut-storage'

it('keeps uninstall revocations across repair of a damaged shortcut file', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-shortcuts-'))
  try {
    const file = join(profile, 'plugin-desktop-shortcuts.json')
    const kept = { key: 'demo.keep', command: 'draft', root: 'keep', chord: 'Ctrl+Alt+Shift+P' }
    const removed = {
      key: 'demo.remove',
      command: 'draft',
      root: 'remove',
      chord: 'Ctrl+Alt+Shift+D'
    }
    const original = JSON.stringify([kept, removed])
    const truncated = original.slice(0, -1)
    await writeFile(file, truncated)
    await removeDesktopShortcuts(profile, 'demo.remove')
    await removeDesktopShortcuts(profile, 'demo.unbound')
    expect(await readFile(file, 'utf8')).toBe(truncated)

    await writeFile(file, original)
    expect(await readDesktopShortcuts(profile)).toEqual([kept])
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([kept])
  } finally {
    await removeTempDirs([profile])
  }
})
