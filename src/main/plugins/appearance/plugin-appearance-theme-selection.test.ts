import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { PluginService } from '../plugin-service'
import { installTestPlugin } from '../plugin-service.test-fixture'
import { createPluginAppearanceService } from './plugin-appearance-service'

it(
  'requires a selection grant on the caller and live approval on the static theme provider',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-appearance-select-'))
    let service: PluginService | null = null
    try {
      const worker = (id: string, kind: string) =>
        installTestPlugin(
          root,
          {
            id,
            manifestVersion: 2,
            execution: 'trusted-worker',
            main: 'worker.mjs',
            engines: { orca: '>=1.4.311' },
            capabilities: [{ kind }]
          },
          { 'worker.mjs': 'export default function () {}' }
        )
      const colors = await worker('colors', 'appearance:write')
      const pack = await installTestPlugin(
        root,
        {
          id: 'pack',
          contributes: {
            themes: [{ id: 'night', title: 'Night', path: 'night.json' }],
            terminalThemes: [{ id: 'night', title: 'Night', path: 'terminal.json' }]
          }
        },
        {
          'night.json': JSON.stringify({
            base: 'dark',
            tokens: { '--background': '#101218', '--foreground': '#eeeeee' }
          }),
          'terminal.json': JSON.stringify({
            schemaVersion: 1,
            mode: 'dark',
            terminal: { background: '#101218', foreground: '#eeeeee', red: '#ff7777' }
          })
        }
      )
      const consents = {
        [colors.pluginKey]: colors.consentFingerprint,
        [pack.pluginKey]: pack.consentFingerprint
      }
      let disabled: string[] = []
      let settings = getDefaultSettings(root)
      settings.theme = 'light'
      settings.terminalColorOverrides = { red: '#0000ff' }
      const appearance = createPluginAppearanceService(
        {
          getSettings: () => settings,
          updateSettings: (updates) => {
            settings = { ...settings, ...updates }
          }
        },
        root,
        () => service
      )
      service = new PluginService({
        userDataPath: root,
        hostVersion: '1.4.311',
        isPluginSystemEnabled: () => true,
        getDisabledPlugins: () => disabled,
        getPluginConsents: () => consents,
        getDevPluginPaths: () => [],
        appearance
      })
      service.setRuntimeDelegate({
        resolveActiveWorktreeContext: async () => null,
        listTerminals: async () => ({ terminals: [] }),
        sendTerminal: async () => ({ accepted: false }),
        dispatchPluginNotification: async () => ({ delivered: false })
      })
      await service.initialize()
      const input = {
        appThemeId: 'plugin:samples.pack/night',
        terminalThemeId: 'plugin:samples.pack/night'
      }
      const before = settings
      expect(
        await service.executeHostCall(colors.pluginKey, 'appearance.selectTheme', input, 'worker')
      ).toMatchObject({ ok: false, code: 'capability_denied' })
      expect(settings).toEqual(before)

      const selector = await worker('selector', 'appearance:select')
      consents[selector.pluginKey] = selector.consentFingerprint
      await service.refresh()
      expect(
        await service.executeHostCall(selector.pluginKey, 'appearance.selectTheme', input, 'worker')
      ).toMatchObject({
        ok: true,
        value: { ...input, mode: 'dark', delivery: 'selected' }
      })
      expect(settings).toEqual({
        ...before,
        theme: 'dark',
        pluginAppThemeDark: 'plugin:samples.pack/night',
        terminalThemeDark: 'plugin:samples.pack/night',
        terminalColorOverrides: undefined,
        terminalPluginPalettes: [
          {
            id: 'plugin:samples.pack/night',
            colors: { background: '#101218', foreground: '#eeeeee', red: '#ff7777' }
          }
        ]
      })
      const selected = settings
      disabled = [pack.pluginKey]
      expect(
        await service.executeHostCall(selector.pluginKey, 'appearance.selectTheme', input, 'worker')
      ).toMatchObject({ ok: false, code: 'invalid_params' })
      expect(settings).toBe(selected)
    } finally {
      await service?.dispose()
      await rm(root, { recursive: true, force: true })
    }
  },
  // Why: the first host call lazily imports the whole host-call runtime, which a cold transform cache makes slow.
  60_000
)
