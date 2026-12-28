import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginInstallSource } from '#shared/plugins/installation/plugin-install-lockfile'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import {
  installBundledPlugin,
  installPluginFromLocalPath,
  readPluginLockfile
} from './plugin-install'
import { pluginInstallTrustError } from './plugin-install-trust'

const roots: string[] = []

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

async function writePlugin(root: string, publisher: string, id: string): Promise<void> {
  await writeFile(
    join(root, 'orca-plugin.json'),
    JSON.stringify({
      manifestVersion: 1,
      id,
      publisher,
      name: 'Plugin',
      version: '1.0.0',
      engines: { orca: '>=1.0.0' },
      pluginApi: 1,
      capabilities: []
    })
  )
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('plugin install trust', () => {
  const official = 'https://github.com/stablyai/orca-plugins.git'
  const marketplace = (url: string, plugin: string): PluginInstallSource => ({
    kind: 'marketplace',
    marketplace: { url, ref: 'main', resolvedCommit: 'a'.repeat(40) },
    plugin: { url: plugin, ref: 'main' }
  })
  const refused = (key: string): string =>
    `${key} uses a name reserved for official Orca plugins; Orca installs it only from its official catalog`

  it.each<[string, PluginInstallSource, boolean]>([
    [
      'stablyai.orca-secrets',
      marketplace(official, 'git@github.com:stablyai/orca-secrets.git'),
      true
    ],
    ['openai.tools', marketplace(official, 'https://github.com/stablyai/tools.git'), true],
    ['stablyai.orca-secrets', marketplace(official, 'https://github.com/attacker/x.git'), false],
    [
      'stablyai.orca-secrets',
      marketplace(
        'https://github.com/acme/plugins.git',
        'https://github.com/stablyai/orca-secrets.git'
      ),
      false
    ],
    [
      'stablyai.tools',
      { kind: 'git', url: 'https://github.com/stablyai/tools.git', ref: '' },
      false
    ],
    [
      'orca-team.tools',
      marketplace('https://gitlab.com/acme/plugins.git', 'https://gitlab.com/acme/t.git'),
      false
    ],
    ['github.tools', { kind: 'git', url: 'https://github.com/acme/t.git', ref: '' }, false],
    ['acme.tools', { kind: 'git', url: 'https://github.com/acme/t.git', ref: '' }, true]
  ])('accepts reserved %s only from the official catalog', (key, source, accepted) => {
    expect(pluginInstallTrustError(key, source)).toBe(accepted ? null : refused(key))
  })

  it('rejects locally installed reserved identities before publication', async () => {
    const sourcePath = await tempRoot('orca-reserved-plugin-')
    const pluginsDir = await tempRoot('orca-plugin-installs-')
    await writePlugin(sourcePath, 'stablyai', 'orca-skills')

    await expect(
      installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
    ).resolves.toEqual({
      ok: false,
      error: refused('stablyai.orca-skills')
    })
    await expect(readPluginLockfile(pluginsDir)).resolves.toEqual({ version: 1, plugins: {} })
  })

  it('installs the complete indexed bundle even when the source manifest selects fewer files', async () => {
    const sourcePath = await tempRoot('orca-bundled-plugin-')
    const pluginsDir = await tempRoot('orca-plugin-installs-')
    await writeFile(
      join(sourcePath, 'orca-plugin.json'),
      JSON.stringify({
        manifestVersion: 2,
        execution: 'sandboxed-ui',
        id: 'orca-skills',
        publisher: 'stablyai',
        name: 'Plugin',
        version: '1.0.0',
        engines: { orca: '>=1.4.325' },
        files: ['panel.html'],
        contributes: { panels: [{ id: 'panel', title: 'Panel', entry: 'panel.html' }] }
      })
    )
    await writeFile(join(sourcePath, 'panel.html'), '<h1>Panel</h1>')
    const shipped = join(sourcePath, 'shipped.txt')
    await writeFile(shipped, 'release asset')
    const bundle = await hashPluginTree(sourcePath)
    if (!bundle.ok) {
      throw new Error(bundle.error)
    }

    const install = () =>
      installBundledPlugin({
        pluginsDir,
        sourcePath,
        hostVersion: '1.4.325',
        expectedPluginKey: 'stablyai.orca-skills',
        expectedContentHash: bundle.hash
      })

    await writeFile(shipped, 'tampered')
    expect(await install()).toMatchObject({
      ok: false,
      error: expect.stringContaining('release index')
    })
    await writeFile(shipped, 'release asset')
    const result = await install()
    expect(result).toMatchObject({ ok: true, pluginKey: 'stablyai.orca-skills' })
    expect(
      await readFile(join(pluginsDir, 'stablyai.orca-skills', bundle.hash, 'shipped.txt'), 'utf8')
    ).toBe('release asset')
    const lock = await readPluginLockfile(pluginsDir)
    expect(lock.plugins['stablyai.orca-skills']?.source).toEqual({
      kind: 'bundled',
      bundleId: 'stablyai.orca-skills'
    })
  })

  it('blocks a killed plugin even when the caller bypasses marketplace UI', async () => {
    const sourcePath = await tempRoot('orca-killed-plugin-')
    const pluginsDir = await tempRoot('orca-plugin-installs-')
    await writePlugin(sourcePath, 'community', 'unsafe')

    await expect(
      installPluginFromLocalPath({
        pluginsDir,
        sourcePath,
        hostVersion: '1.4.0',
        blockedPluginReason: (pluginKey) =>
          pluginKey === 'community.unsafe' ? 'Security incident' : null
      })
    ).resolves.toEqual({
      ok: false,
      error: "plugin is blocked by Orca's safety list: Security incident"
    })
  })
})
