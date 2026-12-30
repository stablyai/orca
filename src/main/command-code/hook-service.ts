import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildManagedCommandHook,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  hookEventList,
  hooksObject
} from '../agent-hooks/installation/configuration/hook-settings-shape'
import {
  createManagedCommandMatcher,
  removeManagedCommands,
  stripManagedHookEntries
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  parseHooksJsonText,
  readHooksJsonWithRaw,
  type HooksJsonSnapshot
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { withoutManagedHooks } from '../agent-hooks/installation/configuration/hooks-json-write'
import {
  readManagedHookEventsFromJson,
  statusFromPresentEvents
} from '../agent-hooks/installation/configuration/managed-hooks-json-events'
import {
  createManagedHookConfigService,
  unusableConfig
} from '../agent-hooks/installation/managed-hook-config-installer'
import { buildCommandCodeManagedScript } from './command-code-managed-script'

const COMMAND_CODE_EVENTS = {
  PreToolUse: { matcher: '.*' },
  PostToolUse: { matcher: '.*' },
  Stop: {}
} as const
const EVENT_NAMES = Object.keys(COMMAND_CODE_EVENTS)

const toText = (config: HooksConfig): string => `${JSON.stringify(config, null, 2)}\n`

type CommandCodeConfig = { raw: string | null; config: HooksConfig }

function usable({ raw, config }: HooksJsonSnapshot, detail: string, kind?: 'parse' | 'read') {
  return config ? { config: { raw, config } } : unusableConfig(detail, kind)
}

export const commandCodeHookService = createManagedHookConfigService<CommandCodeConfig>({
  agent: 'command-code',
  displayName: 'Command Code',
  scriptBaseName: 'command-code-hook',
  script: buildCommandCodeManagedScript,
  configPath: () => join(homedir(), '.commandcode', 'settings.json'),
  remoteConfigPath: (remoteHome) => `${remoteHome.replace(/\/$/, '')}/.commandcode/settings.json`,
  read: (configPath) => {
    const snapshot = readHooksJsonWithRaw(configPath)
    const kind = snapshot.unparsable ? 'parse' : 'read'
    return usable(snapshot, 'Could not parse Command Code settings.json', kind)
  },
  parseRemote: (raw) =>
    usable(
      { raw, config: raw === null ? {} : parseHooksJsonText(raw) },
      'Could not parse remote Command Code settings.json'
    ),
  withHooks: ({ config }, script) => {
    const isManagedCommand = createManagedCommandMatcher(script.fileName)
    const hooks = { ...hooksObject(config.hooks) }
    // Retired events lose Orca's entries; the user's own stay.
    stripManagedHookEntries(hooks, isManagedCommand, new Set(EVENT_NAMES))
    for (const [eventName, matcher] of Object.entries(COMMAND_CODE_EVENTS)) {
      const current = hookEventList(hooks, eventName)
      const managed: HookDefinition = {
        ...matcher,
        hooks: [buildManagedCommandHook(script.command)]
      }
      hooks[eventName] = [...removeManagedCommands(current, isManagedCommand), managed]
    }
    return { text: toText({ ...config, hooks }) }
  },
  withoutHooks: ({ config, raw }, scriptFileName) => {
    const next = withoutManagedHooks(config, raw, createManagedCommandMatcher(scriptFileName))
    return next && toText(next)
  },
  status: ({ config }, command) =>
    statusFromPresentEvents(
      EVENT_NAMES,
      readManagedHookEventsFromJson(config, EVENT_NAMES, (found) => found === command)
    )
})
