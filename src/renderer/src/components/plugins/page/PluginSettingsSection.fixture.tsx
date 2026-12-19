import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { PluginDeclaredSettingsSnapshot } from '../../../../../shared/plugins/contributions/plugin-settings-values'
import type { PluginJsonValue } from '../../../../../shared/plugins/workers/plugin-host-api'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PluginSettingsSection } from './PluginSettingsSection'

const settings: PluginDeclaredSettingsSnapshot['settings'] = [
  {
    key: 'markThroughCli',
    title: "Mark and remove workspaces through Orca's CLI",
    description: 'Experimental. Uses the orca CLI instead of the plugin API.',
    type: 'boolean',
    default: false
  },
  {
    key: 'baseBranch',
    title: 'Base branch',
    description: 'Where new stacks start.',
    type: 'string',
    enum: ['main', 'develop'],
    default: 'main'
  }
]

const store = { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' as const } }
const pluginKey = 'fixture.plugin-settings-section'

function setupWith(values: Record<string, PluginJsonValue>, fields = settings): () => void {
  return () => {
    const plugins = window.api.plugins
    const otherPlugins = plugins.getSettings
    Object.assign(window.api, {
      plugins: {
        ...plugins,
        // Answers only this fixture's plugin: a reused fixture page keeps window.api for the fixtures after it.
        getSettings: async (args: { pluginKey: string }) =>
          args.pluginKey === pluginKey
            ? { settings: fields, values }
            : (otherPlugins?.(args) ?? null)
      }
    })
  }
}

function render(): React.JSX.Element {
  return <PluginSettingsSection pluginKey={pluginKey} revision="1" />
}

export const atDefaults = defineFixture({
  width: 640,
  store,
  setup: setupWith({ markThroughCli: false, baseBranch: 'main' }),
  render
})

export const changed = defineFixture({
  width: 640,
  store,
  setup: setupWith({ markThroughCli: true, baseBranch: 'develop' }),
  render
})

const bank = {
  key: 'bank',
  title: 'Memory bank',
  type: 'string',
  description: 'Choose where the plugin keeps notes.'
} as const
const picker = {
  ...bank,
  dynamicOptions: true,
  enum: ['general', 'release'],
  enumLabels: ['General notes', 'Release notes']
}
export const manualBank = defineFixture({
  width: 640,
  store,
  setup: setupWith({ bank: 'general' }, [bank]),
  render
})
export const scopedBanks = defineFixture({
  width: 640,
  store,
  setup: setupWith({ bank: 'general', 'bank/nova': 'release' }, [
    picker,
    { ...picker, key: 'bank/nova', title: 'Memory bank · Nova', placeholder: 'General notes' },
    { ...picker, key: 'bank/sage', title: 'Memory bank · Sage', placeholder: 'General notes' }
  ]),
  render
})

export const unavailableBanks = defineFixture({
  width: 640,
  store,
  setup: setupWith({ bank: 'legacy', 'bank/nova': 'release' }, [
    picker,
    { key: 'bank/nova', title: 'Memory bank · nova', type: 'string', dynamicOptions: true }
  ]),
  render
})

const connectionFields: PluginDeclaredSettingsSnapshot['settings'] = [
  { key: 'url', title: 'Server URL', type: 'string', order: 1, section: 'Connection' },
  { key: 'token', title: 'API key', type: 'string', secret: true, order: 2, section: 'Connection' },
  {
    key: 'custom',
    title: 'Use separate banks for bots',
    type: 'boolean',
    order: 5,
    section: 'Memory',
    group: 'Bot overrides'
  },
  {
    key: 'project',
    title: 'Project',
    type: 'string',
    dynamicOptions: true,
    enum: ['team', 'private'],
    enumLabels: ['Team workspace', 'Private workspace'],
    order: 3,
    section: 'Memory',
    group: 'Defaults'
  },
  { ...picker, section: 'Memory', group: 'Defaults', order: 4, dependsOn: ['project'] },
  {
    ...picker,
    key: 'bank/nova',
    title: 'Memory bank · Nova',
    section: 'Memory',
    group: 'Bot overrides',
    order: 6,
    dependsOn: ['project'],
    visibleWhen: { key: 'custom', equals: true }
  },
  {
    ...picker,
    key: 'bank/sage',
    title: 'Memory bank · Sage',
    section: 'Memory',
    group: 'Bot overrides',
    order: 6,
    dependsOn: ['project'],
    enabledWhen: { key: 'custom', equals: true },
    placeholder: 'General notes'
  }
]

function connection(result: 'success' | 'timeout' | 'error') {
  return defineFixture({
    width: 640,
    store,
    setup: () => {
      const plugins = window.api.plugins
      const values: Record<string, PluginJsonValue> = {
        url: 'https://notes.example.com',
        project: 'team',
        bank: 'general',
        'bank/nova': 'release',
        custom: result === 'success'
      }
      let tested = false
      Object.assign(window.api, {
        plugins: {
          ...plugins,
          getSettings: async (args: { pluginKey: string }) =>
            args.pluginKey !== pluginKey
              ? (plugins.getSettings?.(args) ?? null)
              : {
                  settings: tested ? connectionFields : connectionFields.slice(0, 2),
                  values,
                  configuredSecrets: ['token'],
                  actions: [{ id: 'test', title: 'Test connection' }]
                },
          runSettingAction: async (args: { pluginKey: string; id: string }) => {
            if (args.pluginKey !== pluginKey) {
              return plugins.runSettingAction?.(args)
            }
            tested = true
            return result
          }
        }
      })
    },
    render,
    interact: async (frame) => {
      const button = Array.from(frame.querySelectorAll('button')).find(
        (node) => node.textContent === 'Test connection'
      )
      button?.click()
      await new Promise<void>((done) => requestAnimationFrame(() => done()))
    }
  })
}

export const connected = connection('success')
export const timedOut = connection('timeout')
export const failed = connection('error')
