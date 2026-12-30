import type { ParseError } from 'jsonc-parser'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  readManagedHookEventsFromJson,
  statusFromPresentEvents
} from '../agent-hooks/installation/configuration/managed-hooks-json-events'
import {
  createManagedHookConfigService,
  unusableConfig
} from '../agent-hooks/installation/managed-hook-config-installer'
import {
  buildSpooledFormPost,
  buildStatusHookScript
} from '../agent-hooks/installation/scripts/status-hook-script'
import {
  applyDevinManagedHooks,
  DEVIN_EVENT_NAMES,
  getDevinConfigPath,
  getDevinRemoteConfigPath,
  removeDevinManagedHooks
} from './hook-settings'
import {
  mergeHookInstallDetail,
  parseDevinHooksConfigText,
  readConfigFromOrcaOverlapDetail,
  readDevinHooksSource,
  serializeDevinHooksConfig
} from './hook-config-json'

export const devinHookService = createManagedHookConfigService<{
  text: string | null
  config: HooksConfig
}>({
  agent: 'devin',
  displayName: 'Devin',
  scriptBaseName: 'devin-hook',
  script: (target) =>
    buildStatusHookScript('devin', target, { post: buildSpooledFormPost('devin') }, {}),
  configPath: getDevinConfigPath,
  remoteConfigPath: getDevinRemoteConfigPath,
  read: (configPath) => {
    const errors: ParseError[] = []
    const config = readDevinHooksSource(configPath, errors)
    return config
      ? { config }
      : unusableConfig('Could not parse Devin config.json', errors.length > 0 ? 'parse' : 'read')
  },
  parseRemote: (text) => {
    const config = text === null ? {} : parseDevinHooksConfigText(text, 'remote Devin config.json')
    return config
      ? { config: { text, config } }
      : unusableConfig('Could not parse remote Devin config.json')
  },
  withHooks: ({ text, config }, { command, fileName }) => ({
    text: serializeDevinHooksConfig(text, applyDevinManagedHooks(config, command, fileName))
  }),
  withoutHooks: ({ text, config }, scriptFileName) => {
    const next = removeDevinManagedHooks(config, scriptFileName)
    return next.changed ? serializeDevinHooksConfig(text, next.config) : null
  },
  status: ({ config }, command) => {
    const status = statusFromPresentEvents(
      DEVIN_EVENT_NAMES,
      readManagedHookEventsFromJson(config, DEVIN_EVENT_NAMES, (found) => found === command)
    )
    const detail = mergeHookInstallDetail(status.detail, readConfigFromOrcaOverlapDetail(config))
    return { ...status, detail }
  }
})
