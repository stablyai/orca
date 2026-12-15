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

function setupWith(values: Record<string, PluginJsonValue>): () => void {
  return () => {
    const plugins = window.api.plugins
    const otherPlugins = plugins.getSettings
    Object.assign(window.api, {
      plugins: {
        ...plugins,
        // Answers only this fixture's plugin: a reused fixture page keeps window.api for the fixtures after it.
        getSettings: async (args: { pluginKey: string }) =>
          args.pluginKey === pluginKey ? { settings, values } : (otherPlugins?.(args) ?? null)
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
