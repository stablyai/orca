import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { removeInstalledPlugin } from '../installation/plugin-removal'
import {
  ensureShortcutInstallationId,
  readDesktopShortcuts,
  removeDesktopShortcuts
} from './plugin-desktop-shortcut-storage'

it('keeps uninstall revocations across repair of a damaged shortcut file', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-shortcuts-'))
  try {
    const file = join(profile, 'plugin-desktop-shortcuts.json')
    const kept = {
      key: 'demo.keep',
      command: 'draft',
      root: 'keep',
      installationId: await ensureShortcutInstallationId(profile, 'demo.keep'),
      chord: 'Ctrl+Alt+Shift+P'
    }
    const removed = {
      key: 'demo.remove',
      command: 'draft',
      root: 'remove',
      installationId: await ensureShortcutInstallationId(profile, 'demo.remove'),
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

it('rejects surviving shortcuts after an older uninstall removes only the plugin and its data', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-shortcuts-'))
  try {
    const key = 'demo.reinstall'
    const legacy = { key, command: 'draft', root: 'same', chord: 'Ctrl+Alt+Shift+P' }
    const saved = { ...legacy, installationId: await ensureShortcutInstallationId(profile, key) }
    const file = join(profile, 'plugin-desktop-shortcuts.json')
    await writeFile(file, JSON.stringify([saved]))
    expect(await readDesktopShortcuts(profile)).toEqual([saved])

    await removeInstalledPlugin({
      pluginsDir: join(profile, 'plugins'),
      pluginsDataDir: join(profile, 'plugins-data'),
      pluginKey: key
    })
    expect(await readDesktopShortcuts(profile)).toEqual([])

    const fresh = {
      ...saved,
      command: 'other',
      chord: 'Ctrl+Alt+Shift+D',
      installationId: await ensureShortcutInstallationId(profile, key)
    }
    await writeFile(file, JSON.stringify([legacy, saved, fresh]))
    expect(await readDesktopShortcuts(profile)).toEqual([fresh])
  } finally {
    await removeTempDirs([profile])
  }
})
