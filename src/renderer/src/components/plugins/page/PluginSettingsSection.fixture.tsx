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
  setup: setupWith({ markThroughCli: false, baseBranch: 'main' }),
  render
})

export const changed = defineFixture({
  width: 640,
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
  setup: setupWith({ bank: 'general' }, [bank]),
  render
})
export const scopedBanks = defineFixture({
  width: 640,
  setup: setupWith({ bank: 'general', 'bank/nova': 'release' }, [
    picker,
    { ...picker, key: 'bank/nova', title: 'Memory bank · Nova', placeholder: 'General notes' },
    { ...picker, key: 'bank/sage', title: 'Memory bank · Sage', placeholder: 'General notes' }
  ]),
  render
})

export const unavailableBanks = defineFixture({
  width: 640,
  setup: setupWith({ bank: 'legacy', 'bank/nova': 'release' }, [
    picker,
    { key: 'bank/nova', title: 'Memory bank · nova', type: 'string', dynamicOptions: true }
  ]),
  render
})
