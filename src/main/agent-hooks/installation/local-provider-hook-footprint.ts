import { join } from 'node:path'
import { getPluginPath, isManagedPlugin } from '../../amp/managed-plugin-install-status'
import { ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES } from '../../antigravity/hook-events'
import { getAntigravityHookConfigPath } from '../../antigravity/hook-service'
import { getCommandCodeHookConfigPath } from '../../command-code/hook-service'
import { getCopilotHookConfigPath } from '../../copilot/hook-service'
import { getCursorHookConfigPath } from '../../cursor/hook-service'
import { getDroidHookConfigDirectory } from '../../droid/hook-service'
import { getGrokHookConfigPath } from '../../grok/hook-service'
import { getKimiHookConfigPath } from '../../kimi/hook-service'
import { getDevinConfigPath } from '../../devin/hook-settings'
import { getDshConfigPath, getDshManagedHooksPath } from '../../dsh/hook-settings'
import { readManagedDshHooksConfigPath } from '../../dsh/dsh-home-patch'
import { getHermesHome } from '../../hermes/hermes-default-home'
import { getPluginDir } from '../../hermes/hermes-home-filesystem'
import { HERMES_PLUGIN_MARKER } from '../../hermes/hermes-managed-plugin-source'
import { parseJcodeHooksTable } from '../../jcode/hook-config'
import { getJcodeConfigPath } from '../../jcode/hook-settings'
import {
  getKiroAgentsDir,
  getKiroManagedCommandMatcher,
  isKiroAgentConfigFileName,
  isKiroHooksConfigSupported,
  readManagedKiroHookEvents
} from '../../kiro/hook-settings'
import {
  getKiroStandaloneHooksFilePath,
  readManagedKiroStandaloneTriggers
} from '../../kiro/standalone-hook-settings'
import { readManagedKimiHookEvents } from '../../kimi/kimi-hook-config-toml'
import { getMuseConfigPath, getMuseManagedHooksPath } from '../../muse/hook-settings'
import { parseMuseSettingsText } from '../../muse/hook-config-json'
import { parseZCodeConfigText } from '../../zcode/hook-config-json'
import {
  getZCodeAppCliSettingsPath,
  getZCodeConfigPath,
  getZCodeManagedScriptFileName,
  readManagedZCodeHookEvents
} from '../../zcode/hook-settings'
import { createManagedCommandMatcher } from './commands/managed-hook-command-matching'
import { isLoadableToml } from './configuration/loadable-toml'
import { decodeHooksJsonc } from './configuration/hooks-jsonc-read'
import {
  combineAgentHookFootprints,
  readAgentHookFootprintDirectory,
  readAgentHookFootprintFile,
  type AgentHookFootprint
} from './agent-hook-footprint-file'
import {
  inspectHookEventRegistrations,
  readHookJsonFootprint
} from './agent-hook-registration-footprint'

function inspectHermesPlugin(home: string): AgentHookFootprint {
  const directory = getPluginDir(home)
  const inspect = (text: string): AgentHookFootprint =>
    text.includes(HERMES_PLUGIN_MARKER) ? 'present' : 'absent'
  const manifest = readAgentHookFootprintFile(join(directory, 'plugin.yaml'), inspect)
  return manifest === 'present'
    ? manifest
    : combineAgentHookFootprints([
        manifest,
        readAgentHookFootprintFile(join(directory, '__init__.py'), inspect)
      ])
}

export function readLocalProviderHookFootprint(userHome: string): AgentHookFootprint {
  const home = (...path: string[]) => join(userHome, ...path)
  const inspectEventConfig = (path: string, name: string) =>
    readHookJsonFootprint(path, (config) =>
      inspectHookEventRegistrations(config.hooks, createManagedCommandMatcher(name))
    )
  function* inspectProviders(): Iterable<AgentHookFootprint> {
    yield inspectEventConfig(home('.qoder', 'settings.json'), 'qoder-hook.sh')
    yield inspectEventConfig(home('.qoder-cn', 'settings.json'), 'qoder-cn-hook.sh')
    yield inspectEventConfig(home('.qwen', 'settings.json'), 'qwen-code-hook.sh')
    yield inspectEventConfig(home('.codebuddy', 'settings.json'), 'codebuddy-hook.sh')
    yield inspectEventConfig(getCursorHookConfigPath(), 'cursor-hook.sh')
    yield inspectEventConfig(getCommandCodeHookConfigPath(), 'command-code-hook.sh')
    yield inspectEventConfig(getDevinConfigPath(), 'devin-hook.sh')
    yield inspectEventConfig(getGrokHookConfigPath(), 'grok-hook.sh')
    yield inspectEventConfig(getCopilotHookConfigPath(), 'copilot-hook.sh')
    yield readHookJsonFootprint(getAntigravityHookConfigPath(), ({ hooks }) => {
      const matchers = ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES.map(createManagedCommandMatcher)
      return inspectHookEventRegistrations(hooks, (command) =>
        matchers.some((match) => match(command))
      )
    })
    yield inspectEventConfig(join(getDroidHookConfigDirectory(), 'settings.json'), 'droid-hook.sh')
    yield readAgentHookFootprintFile(join(getDroidHookConfigDirectory(), 'hooks.json'), (text) => {
      const decoded = decodeHooksJsonc(text, 'Factory hooks.json', null).config
      return decoded
        ? inspectHookEventRegistrations(decoded, createManagedCommandMatcher('droid-hook.sh'))
        : 'unknown'
    })
    yield readAgentHookFootprintFile(getPluginPath(), (text) =>
      isManagedPlugin(text) ? 'present' : 'absent'
    )
    const hermes = getHermesHome()
    yield inspectHermesPlugin(hermes)
    yield readAgentHookFootprintDirectory(join(hermes, 'profiles'), 64, (_name, profile) =>
      inspectHermesPlugin(profile)
    )
    yield readAgentHookFootprintFile(getJcodeConfigPath(), (text) => {
      const hooks = parseJcodeHooksTable(text)
      if (!hooks || !isLoadableToml(text)) {
        return 'unknown'
      }
      const matches = createManagedCommandMatcher('jcode-hook.sh')
      return Object.values(hooks).flat().some(matches) ? 'present' : 'absent'
    })
    yield readAgentHookFootprintFile(getKimiHookConfigPath(), (text) => {
      const result = readManagedKimiHookEvents(text, createManagedCommandMatcher('kimi-hook.sh'))
      return result.size > 0 ? 'present' : isLoadableToml(text) ? 'absent' : 'unknown'
    })
    yield readAgentHookFootprintFile(getDshConfigPath(), (text) =>
      readManagedDshHooksConfigPath(text) === getDshManagedHooksPath() ? 'present' : 'absent'
    )
    yield readAgentHookFootprintFile(getMuseConfigPath(), (text) => {
      const config = parseMuseSettingsText(text, 'Muse settings.json')
      return config?.managed_hooks_path === getMuseManagedHooksPath()
        ? 'present'
        : config
          ? 'absent'
          : 'unknown'
    })
    for (const path of new Set([getZCodeConfigPath(), getZCodeAppCliSettingsPath()])) {
      yield readAgentHookFootprintFile(path, (text) => {
        const config = parseZCodeConfigText(text, 'ZCode settings')
        return config === null
          ? 'unknown'
          : readManagedZCodeHookEvents(config, getZCodeManagedScriptFileName()).size > 0
            ? 'present'
            : 'absent'
      })
    }
    const kiroCommand = getKiroManagedCommandMatcher()
    yield readHookJsonFootprint(getKiroStandaloneHooksFilePath(), (config) =>
      readManagedKiroStandaloneTriggers(config).size > 0 ? 'present' : 'absent'
    )
    yield readAgentHookFootprintDirectory(getKiroAgentsDir(), 64, (name, path) =>
      isKiroAgentConfigFileName(name)
        ? readHookJsonFootprint(path, (config) =>
            !isKiroHooksConfigSupported(config)
              ? 'unknown'
              : readManagedKiroHookEvents(config, kiroCommand).size > 0
                ? 'present'
                : 'absent'
          )
        : 'absent'
    )
  }
  return combineAgentHookFootprints(inspectProviders())
}
