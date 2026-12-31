import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  createManagedCommandMatcher,
  stripManagedHookEntries
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HooksConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { hooksJsonErrorStatus } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { getSystemConfigPath } from './codex-hook-definition'
import { CODEX_HOOK_EVENT_LABEL, getCodexManagedScriptFileName } from './codex-hook-identity'

// Codex parses these too, but Orca has no label for them.
const CODEX_PARSED_EVENTS = [
  ...Object.keys(CODEX_HOOK_EVENT_LABEL),
  'PreModelRequest',
  'PostModelRequest'
]

function holdsNull(definition: unknown): boolean {
  return (
    definition === null ||
    (isPlainRecord(definition) &&
      (definition.hooks === null ||
        (Array.isArray(definition.hooks) && definition.hooks.includes(null))))
  )
}

/** One null under an event Codex parses makes it load no hook from the whole file. */
export function describeCodexNullHookEntry(
  configPath: string,
  hooks: HooksConfig['hooks']
): string | null {
  const eventName = CODEX_PARSED_EVENTS.find((name) => {
    const definitions: unknown = hooks?.[name]
    return Array.isArray(definitions) && definitions.some(holdsNull)
  })
  return eventName
    ? `${configPath} has a null entry under ${eventName}, so Codex ignores every hook in that file. Remove the null entry to get Codex status in Orca.`
    : null
}

/** Refuses an install: a hook added to that file would never run. */
export function codexNullHookEntryStatus(
  configPath: string,
  hooks: HooksConfig['hooks'],
  scriptFileName = getCodexManagedScriptFileName()
): AgentHookInstallStatus | null {
  const detail = describeCodexNullHookEntry(configPath, hooks)
  return detail === null
    ? null
    : {
        ...hooksJsonErrorStatus('codex', configPath, detail, false),
        managedHooksPresent: stripManagedHookEntries(
          { ...hooks },
          createManagedCommandMatcher(scriptFileName)
        )
      }
}

/** A read reports what is in the file; the null is only the reason why Orca's hook does not run. */
export function withCodexNullHookEntry(
  status: AgentHookInstallStatus,
  hooks: HooksConfig['hooks'],
  readHooks: (configPath: string) => HooksConfig['hooks']
): AgentHookInstallStatus {
  const own = describeCodexNullHookEntry(status.configPath, hooks)
  if (own === null) {
    return status
  }
  // Orca's copy takes its null from the user's own file, so name that file when both hold one.
  const systemPath = getSystemConfigPath()
  const detail =
    systemPath === status.configPath
      ? own
      : (describeCodexNullHookEntry(systemPath, readHooks(systemPath)) ?? own)
  return {
    ...status,
    state: status.managedHooksPresent ? 'partial' : 'not_installed',
    detail,
    failureKind: 'read'
  }
}
