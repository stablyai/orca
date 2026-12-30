import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix as pathPosix } from 'node:path'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { statusFromPresentEvents } from '../agent-hooks/installation/configuration/managed-hooks-json-events'
import { createManagedHookConfigService } from '../agent-hooks/installation/managed-hook-config-installer'
import {
  buildSpooledFormPost,
  buildStatusHookScript
} from '../agent-hooks/installation/scripts/status-hook-script'
import {
  applyManagedKimiHooks,
  KIMI_HOOK_EVENTS,
  inspectManagedKimiHooks,
  removeManagedKimiHooks
} from './kimi-hook-config-toml'

// Honor the same KIMI_CODE_HOME as the CLI and session scanner.
function getConfigPath(): string {
  return join(process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code'), 'config.toml')
}

const UNMERGEABLE_CONFIG_DETAIL =
  "Could not add Orca's [[hooks]] without making Kimi config.toml invalid. Remove the inline `hooks = [...]` line from config.toml or convert it to [[hooks]] tables, then restart Orca."

// The matcher also takes the .sh entries older builds wrote on Windows.
const isManagedKimiCommand = createManagedCommandMatcher('kimi-hook.sh')

/** Empty means missing; null means unreadable and must surface an error. */
function readConfigToml(configPath: string): string | null {
  if (!existsSync(configPath)) {
    return ''
  }
  try {
    return readFileSync(configPath, 'utf-8')
  } catch {
    return null
  }
}

// An open value can hide an older block or swallow a new one until the file is repaired.
function checkedKimiConfig(
  configPath: string,
  text: string | null,
  location: 'local' | 'remote'
): { text: string; events: Set<string> } | AgentHookInstallStatus {
  const hooks = text === null ? null : inspectManagedKimiHooks(text, isManagedKimiCommand)
  if (text !== null && hooks?.complete && !hooks.unsafe) {
    return { text, events: hooks.events }
  }
  return {
    agent: 'kimi',
    state: 'error',
    configPath,
    managedHooksPresent: hooks?.present ?? false,
    ...(location === 'local' && !hooks?.unsafe ? { failureKind: hooks ? 'parse' : 'read' } : {}),
    detail:
      text === null
        ? 'Could not read Kimi config.toml'
        : hooks?.unsafe
          ? 'Could not safely update a hand-edited Orca hook. Check its [[hooks]] table in config.toml.'
          : 'Could not verify Kimi hooks. Close the unfinished string or array in config.toml and try again.'
  }
}

function readKimiConfig(configPath: string, text: string | null, location: 'local' | 'remote') {
  const checked = checkedKimiConfig(configPath, text, location)
  return 'text' in checked ? { config: checked } : { problem: checked }
}

export const kimiHookService = createManagedHookConfigService<{
  text: string
  events: Set<string>
}>({
  agent: 'kimi',
  displayName: 'Kimi',
  scriptBaseName: 'kimi-hook',
  script: (target) =>
    buildStatusHookScript('kimi', target, { post: buildSpooledFormPost('kimi') }, {}),
  configPath: getConfigPath,
  remoteConfigPath: (remoteHome) => pathPosix.join(remoteHome, '.kimi-code', 'config.toml'),
  newFileMode: 0o600,
  read: (configPath) => readKimiConfig(configPath, readConfigToml(configPath), 'local'),
  // Kimi creates config lazily; a missing remote file starts empty.
  parseRemote: (text, configPath) => readKimiConfig(configPath, text ?? '', 'remote'),
  withHooks: ({ text }, { command }) => {
    const next = applyManagedKimiHooks(text, command, isManagedKimiCommand)
    // A refused merge still writes the repaired text that drops a stale duplicate block.
    return next?.installed
      ? { text: next.text }
      : { text: next?.text ?? null, refusal: UNMERGEABLE_CONFIG_DETAIL }
  },
  withoutHooks: ({ text }) => {
    const next = removeManagedKimiHooks(text, isManagedKimiCommand)
    return next.changed ? next.text : null
  },
  status: ({ events }) => statusFromPresentEvents(KIMI_HOOK_EVENTS, events)
})
