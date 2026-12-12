import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { PluginCommandRegistry } from './plugin-command-registry'

const request = {
  manifestVersion: 1,
  id: 'shortcuts',
  publisher: 'samples',
  name: 'Shortcuts',
  version: '1.0.0',
  engines: { orca: '>=1.4.307' },
  pluginApi: 1,
  capabilities: [],
  contributes: {
    commands: [
      { id: 'first', title: 'First', action: 'sidebar.left.toggle' },
      { id: 'second', title: 'Second', action: 'sidebar.left.toggle' }
    ],
    keybindings: [
      { command: 'first', key: 'Ctrl+1', platforms: { darwin: 'Cmd+Ctrl+1' } },
      { command: 'second', key: 'Ctrl+2', platforms: { darwin: 'Ctrl+1' } }
    ]
  }
}

it('resolves and compares each platform’s actual default chords independently', () => {
  const manifest = pluginManifestSchema.parse(request)
  const registry = new PluginCommandRegistry()
  for (const [platform, expected] of [
    ['darwin', ['Cmd+Ctrl+1', 'Ctrl+1']],
    ['linux', ['Ctrl+1', 'Ctrl+2']],
    ['win32', ['Ctrl+1', 'Ctrl+2']]
  ] as const) {
    registry.reconcile(
      [
        {
          pluginKey: 'samples.shortcuts',
          rootDir: '/plugins/shortcuts',
          manifest,
          consentFingerprint: 'shortcuts',
          contentHash: 'shortcuts',
          isDev: false
        }
      ],
      () => true,
      {},
      platform
    )
    expect(
      registry.list().flatMap((command) => command.keybindings.map((binding) => binding.key))
    ).toEqual(expected)
  }

  const clash = structuredClone(request)
  clash.contributes.keybindings[1]!.platforms.darwin = 'Ctrl+Cmd+1'
  expect(pluginManifestSchema.safeParse(clash).error?.issues).toContainEqual(
    expect.objectContaining({
      path: ['contributes', 'keybindings', 1],
      message: expect.stringContaining('(darwin)')
    })
  )
  expect(
    pluginManifestSchema.safeParse({ ...request, engines: { orca: '>=1.4.306' } }).error?.issues
  ).toContainEqual(expect.objectContaining({ path: ['engines', 'orca'] }))
})
