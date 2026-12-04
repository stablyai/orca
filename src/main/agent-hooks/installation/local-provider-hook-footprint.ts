import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { parse as parseYaml } from 'yaml'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { getPluginPath, isManagedPlugin } from '../../amp/managed-plugin-install-status'
import { ANTIGRAVITY_HOOK_BUNDLE_NAME } from '../../antigravity/hook-events'
import { createAntigravityManagedCommandMatcher } from '../../antigravity/hooks-json-bundle'
import { getAntigravityHookConfigPath } from '../../antigravity/hook-service'
import { getCommandCodeHookConfigPath } from '../../command-code/hook-service'
import { getCopilotHookConfigPath } from '../../copilot/hook-service'
import { getCursorHookConfigPath } from '../../cursor/hook-service'
import { getDroidHookConfigDirectory } from '../../droid/hook-service'
import { getGrokHookConfigPath } from '../../grok/hook-service'
import { getKimiHookConfigPath } from '../../kimi/hook-service'
import { getDevinConfigPath } from '../../devin/hook-settings'
import { getDshConfigPath } from '../../dsh/hook-settings'
import { findManagedDshPatchRegion } from '../../dsh/dsh-home-patch'
import { getHermesHome } from '../../hermes/hermes-default-home'
import { getPluginDir } from '../../hermes/hermes-home-filesystem'
import { HERMES_PLUGIN_MARKER } from '../../hermes/hermes-managed-plugin-source'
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
import { getMuseConfigPath, MUSE_MANAGED_HOOKS_FILE_NAME } from '../../muse/hook-settings'
import { parseMuseSettingsText } from '../../muse/hook-config-json'
import { parseZCodeConfigText } from '../../zcode/hook-config-json'
import {
  getZCodeAppCliSettingsPath,
  getZCodeConfigPath,
  getZCodeManagedScriptFileName
} from '../../zcode/hook-settings'
import { createManagedCommandMatcher } from './commands/managed-hook-command-matching'
import { isLoadableToml } from './configuration/loadable-toml'
import { decodeHooksJsonc } from './configuration/hooks-jsonc-read'
import { isPlainObject } from './configuration/hooks-json-read'
import { isManagedScriptPathValue } from './commands/managed-hook-command-ownership'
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

function isWellFormedKiroHookList(hooks: unknown[]): boolean {
  return hooks.every(
    (entry) =>
      isPlainObject(entry) &&
      typeof entry.trigger === 'string' &&
      isPlainObject(entry.action) &&
      typeof entry.action.type === 'string' &&
      (entry.action.type !== 'command' || typeof entry.action.command === 'string')
  )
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
    yield readHookJsonFootprint(getAntigravityHookConfigPath(), (config) =>
      inspectHookEventRegistrations(
        config[ANTIGRAVITY_HOOK_BUNDLE_NAME],
        createAntigravityManagedCommandMatcher()
      )
    )
    const factory = getDroidHookConfigDirectory()
    yield inspectEventConfig(join(factory, 'settings.json'), 'droid-hook.sh')
    for (const file of [join(factory, 'hooks.json'), join(factory, 'hooks', 'hooks.json')]) {
      yield readAgentHookFootprintFile(file, (text) => {
        // Matches the Droid hooks.json reader, which drops a leading BOM.
        const decoded = decodeHooksJsonc(
          withoutByteOrderMark(text),
          'Factory hooks.json',
          null
        ).config
        return decoded
          ? inspectHookEventRegistrations(decoded, createManagedCommandMatcher('droid-hook.sh'))
          : 'unknown'
      })
    }
    yield readAgentHookFootprintFile(getPluginPath(), (text) =>
      isManagedPlugin(text) ? 'present' : 'absent'
    )
    const hermes = getHermesHome()
    yield inspectHermesPlugin(hermes)
    yield readAgentHookFootprintDirectory(join(hermes, 'profiles'), 64, (_name, profile) =>
      inspectHermesPlugin(profile)
    )
    yield readAgentHookFootprintFile(getJcodeConfigPath(), (text) => {
      const { hooks } = parseToml(text)
      if (hooks === undefined) {
        return 'absent'
      }
      if (!isPlainObject(hooks)) {
        return 'unknown'
      }
      const matches = createManagedCommandMatcher('jcode-hook.sh')
      const commands = Object.values(hooks).flat()
      return commands.some((command) => typeof command === 'string' && matches(command))
        ? 'present'
        : commands.every((command) => typeof command === 'string')
          ? 'absent'
          : 'unknown'
    })
    yield readAgentHookFootprintFile(getKimiHookConfigPath(), (text) => {
      const result = readManagedKimiHookEvents(text, createManagedCommandMatcher('kimi-hook.sh'))
      return result.size > 0 ? 'present' : isLoadableToml(text) ? 'absent' : 'unknown'
    })
    yield readAgentHookFootprintFile(getDshConfigPath(), (text) => {
      if (findManagedDshPatchRegion(text)) {
        return 'present'
      }
      const patch: unknown = parseYaml(text)
      return patch === null || Array.isArray(patch) ? 'absent' : 'unknown'
    })
    yield readAgentHookFootprintFile(getMuseConfigPath(), (text) => {
      const config = parseMuseSettingsText(text, 'Muse settings.json')
      const pointer = config?.managed_hooks_path
      if (!config || (pointer !== undefined && typeof pointer !== 'string')) {
        return 'unknown'
      }
      return typeof pointer === 'string' &&
        isManagedScriptPathValue(pointer, new Set([MUSE_MANAGED_HOOKS_FILE_NAME]))
        ? 'present'
        : 'absent'
    })
    for (const path of new Set([getZCodeConfigPath(), getZCodeAppCliSettingsPath()])) {
      yield readAgentHookFootprintFile(path, (text) => {
        const config = parseZCodeConfigText(text, 'ZCode settings')
        return !config ||
          (config.hooks !== undefined &&
            (!isPlainObject(config.hooks) ||
              (config.hooks.enabled !== undefined && typeof config.hooks.enabled !== 'boolean')))
          ? 'unknown'
          : inspectHookEventRegistrations(
              config.hooks?.events,
              createManagedCommandMatcher(getZCodeManagedScriptFileName())
            )
      })
    }
    const kiroCommand = getKiroManagedCommandMatcher()
    yield readHookJsonFootprint(getKiroStandaloneHooksFilePath(), (config) => {
      if (readManagedKiroStandaloneTriggers(config).size > 0) {
        return 'present'
      }
      return Array.isArray(config.hooks) && isWellFormedKiroHookList(config.hooks)
        ? 'absent'
        : 'unknown'
    })
    yield readAgentHookFootprintDirectory(getKiroAgentsDir(), 64, (name, path) =>
      isKiroAgentConfigFileName(name)
        ? readHookJsonFootprint(path, (config) => {
            if (readManagedKiroHookEvents(config, kiroCommand).size > 0) {
              return 'present'
            }
            if (!isKiroHooksConfigSupported(config)) {
              return 'unknown'
            }
            return Array.isArray(config.hooks)
              ? isWellFormedKiroHookList(config.hooks)
                ? 'absent'
                : 'unknown'
              : inspectHookEventRegistrations(config.hooks, kiroCommand)
          })
        : 'absent'
    )
  }
  return combineAgentHookFootprints(inspectProviders())
}
