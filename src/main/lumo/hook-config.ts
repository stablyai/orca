import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { MANAGED_HOOK_TIMEOUT_MILLISECONDS } from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'

export const LUMO_HOOK_EVENTS = [
  'session_start',
  'user_prompt',
  'pre_tool',
  'post_tool',
  'turn_end',
  'session_end'
] as const

const isManagedCommand = createManagedCommandMatcher('lumo-hook.sh')

export function updateLumoHooks(
  config: Record<string, unknown> | null,
  command?: string
): { config: Record<string, unknown>; present: Set<string> } | null {
  if (!config) {
    return null
  }
  const present = new Set<string>()
  function keepUserHook(entry: unknown, event?: string): boolean {
    if (
      !isPlainObject(entry) ||
      typeof entry.command !== 'string' ||
      !isManagedCommand(entry.command)
    ) {
      return true
    }
    const name = event ?? entry.event
    if (typeof name === 'string') {
      present.add(name)
    }
    return false
  }

  const hooks = config.hooks
  const definition = { command, timeout_ms: MANAGED_HOOK_TIMEOUT_MILLISECONDS }
  if (hooks === undefined || hooks === null || Array.isArray(hooks)) {
    if (hooks?.some((entry: unknown) => !isPlainObject(entry) || typeof entry.event !== 'string')) {
      return null
    }
    const next = (hooks ?? []).filter((entry: unknown) => keepUserHook(entry))
    if (command) {
      next.push(...LUMO_HOOK_EVENTS.map((event) => ({ event, ...definition })))
    }
    return { config: { ...config, hooks: next }, present }
  }
  if (!isPlainObject(hooks)) {
    return null
  }
  const next = { ...hooks }
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries) || !entries.every(isPlainObject)) {
      if (LUMO_HOOK_EVENTS.some((name) => name === event)) {
        return null
      }
      continue
    }
    const kept = entries.filter((entry: unknown) => keepUserHook(entry, event))
    if (kept.length === 0 && entries.length > 0) {
      delete next[event]
    } else {
      next[event] = kept
    }
  }
  if (command) {
    for (const event of LUMO_HOOK_EVENTS) {
      const entries = next[event]
      next[event] = Array.isArray(entries) ? [...entries, definition] : [definition]
    }
  }
  return { config: { ...config, hooks: next }, present }
}
