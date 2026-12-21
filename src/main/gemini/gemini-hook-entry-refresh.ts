import { readFile } from 'node:fs/promises'
import {
  buildManagedCommandHook,
  MANAGED_HOOK_TIMEOUT_MILLISECONDS,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  createManagedCommandMatcher,
  hookDefinitionHasManagedCommand,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { parseHooksJsonText } from '../agent-hooks/installation/configuration/hooks-json-read'

/** Orca's Gemini hooks replace any it wrote earlier; the user's own hooks stay. */
export function withManagedGeminiHooks<TEvent extends string>(
  config: HooksConfig,
  command: string,
  scriptFileName: string,
  allEvents: readonly TEvent[],
  options: { events?: readonly TEvent[]; onlyOwnedEvents?: boolean } = {}
): { hooks: HooksConfig['hooks']; changed: boolean; wroteEvent: boolean } {
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)
  const nextHooks = { ...config.hooks }
  const managedEvents = new Set<string>(allEvents)
  let changed = false
  let wroteEvent = false

  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (managedEvents.has(eventName) || !Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (cleaned.length !== definitions.length || cleaned.some((d, i) => d !== definitions[i])) {
      changed = true
    }
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }

  for (const eventName of options.events ?? allEvents) {
    const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
    if (
      options.onlyOwnedEvents &&
      !current.some((definition) => hookDefinitionHasManagedCommand(definition, isManagedCommand))
    ) {
      continue
    }
    const cleaned = removeManagedCommands(current, isManagedCommand)
    const definition: HookDefinition = {
      // Gemini hook timeouts use milliseconds.
      hooks: [buildManagedCommandHook(command, MANAGED_HOOK_TIMEOUT_MILLISECONDS)]
    }
    nextHooks[eventName] = [...cleaned, definition]
    wroteEvent = true
    changed = true
  }
  return { hooks: nextHooks, changed, wroteEvent }
}

/** Events whose Orca Gemini entries differ from this build's single entry; retired events always count. */
export async function scanManagedGeminiEntries<TEvent extends string>(
  configPath: string,
  command: string,
  scriptFileName: string,
  events: readonly TEvent[]
): Promise<{ events: TEvent[]; outdated: boolean }> {
  const scan: { events: TEvent[]; outdated: boolean } = { events: [], outdated: false }
  const raw = await readFile(configPath, 'utf8').catch(() => null)
  const hooks = raw === null ? {} : (parseHooksJsonText(raw)?.hooks ?? {})
  const isManaged = createManagedCommandMatcher(scriptFileName)
  for (const [eventName, definitions] of Object.entries(hooks)) {
    const managed = Array.isArray(definitions)
      ? definitions.filter((definition) => hookDefinitionHasManagedCommand(definition, isManaged))
      : []
    if (managed.length === 0) {
      continue
    }
    const event = events.find((candidate) => candidate === eventName)
    if (!event) {
      scan.outdated = true
      continue
    }
    const managedHooks = managed.flatMap((d) => (d.hooks ?? []).filter((h) => isManaged(h.command)))
    if (managed.length > 1 || managedHooks.length !== 1 || managedHooks[0].command !== command) {
      scan.events.push(event)
      scan.outdated = true
    }
  }
  return scan
}
