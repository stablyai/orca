import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { HooksConfig } from './hook-config-schema'

export type ManagedHookEventsStatus = Pick<
  AgentHookInstallStatus,
  'state' | 'managedHooksPresent' | 'detail'
>

/** `present` may hold events Orca no longer lists: a leftover hook is partial, not absent. */
export function statusFromPresentEvents(
  events: readonly string[],
  present: ReadonlySet<string>
): ManagedHookEventsStatus {
  const missing = events.filter((eventName) => !present.has(eventName))
  if (missing.length === 0) {
    return { state: 'installed', managedHooksPresent: true, detail: null }
  }
  if (present.size === 0) {
    return { state: 'not_installed', managedHooksPresent: false, detail: null }
  }
  const detail = `Managed hook missing for events: ${missing.join(', ')}`
  return { state: 'partial', managedHooksPresent: true, detail }
}

/** The events a `{ hooks: { Event: [{ hooks: [{ command }] }] } }` settings file runs exactly this command for. */
export function hooksJsonEventsRunning(
  config: HooksConfig,
  events: readonly string[],
  command: string
): Set<string> {
  return new Set(
    events.filter((eventName) => {
      const definitions = config.hooks?.[eventName]
      return (
        Array.isArray(definitions) &&
        definitions.some((definition) =>
          (definition.hooks ?? []).some((hook) => hook.command === command)
        )
      )
    })
  )
}

/** Treat malformed user-edited nodes as absent events when reporting installation status. */
export function readManagedHookEventsFromJson(
  parsed: unknown,
  events: readonly string[],
  isManagedCommand: (command: string | undefined) => boolean
): Set<string> {
  const hooks = isPlainRecord(parsed) && isPlainRecord(parsed.hooks) ? parsed.hooks : {}
  return new Set(
    events.filter((event) =>
      asArray(hooks[event]).some((definition) =>
        asArray(isPlainRecord(definition) ? definition.hooks : null).some((hook) =>
          isManagedCommand(readCommand(hook))
        )
      )
    )
  )
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function readCommand(hook: unknown): string | undefined {
  const command = isPlainRecord(hook) ? hook.command : undefined
  return typeof command === 'string' ? command : undefined
}
