// Coda's hooks are Claude-Code-compatible: each event maps to matcher groups whose `hooks` arrays
// hold `{command}` handlers. Orca's managed entry is a group with an empty matcher (all invocations)
// and a single handler, so user groups and user commands survive installs and removals.
export type CodaHookCommandHandler = { command: string } | string
export type CodaHookGroup = { hooks: readonly CodaHookCommandHandler[] }
export type CodaHooksTable = Record<string, readonly CodaHookGroup[]>

export function parseCodaHooksTable(content: string): CodaHooksTable | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return null
  }
  const record = asRecord(parsed)
  if (!record) {
    return null
  }
  const hooks = asRecord(record.hooks)
  if (!hooks) {
    return {}
  }
  const table: Record<string, readonly CodaHookGroup[]> = {}
  for (const [event, value] of Object.entries(hooks)) {
    const groups = parseGroups(value)
    if (groups !== null) {
      table[event] = groups
    }
  }
  return table
}

export function applyCodaManagedHooks(
  content: string,
  events: readonly string[],
  managedCommand: string
): { content: string; userOwnedEvents: string[] } {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return { content, userOwnedEvents: [] }
  }
  const record = asRecord(parsed)
  if (!record) {
    return { content, userOwnedEvents: [] }
  }
  const hooks = asRecord(record.hooks) ?? {}
  const next: Record<string, unknown> = { ...hooks }
  const userOwnedEvents: string[] = []
  for (const event of events) {
    const groups = parseGroups(hooks[event]) ?? []
    const kept: CodaHookGroup[] = []
    let userOwned = false
    for (const group of groups) {
      const remaining = group.hooks.filter(
        (handler) => !isOwnedCodaHookCommand(handlerCommand(handler))
      )
      if (remaining.length < group.hooks.length) {
        userOwned = true
      }
      // Drop only groups whose every handler is Orca's; a mixed group keeps its user handlers.
      if (remaining.length > 0) {
        kept.push({ hooks: remaining })
      }
    }
    if (userOwned) {
      userOwnedEvents.push(event)
    }
    kept.push({ hooks: [{ command: managedCommand }] })
    next[event] = kept
  }
  return {
    content: JSON.stringify({ ...record, hooks: next }, null, 2),
    userOwnedEvents
  }
}

export function removeCodaManagedHooks(content: string): { content: string; changed: boolean } {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return { content, changed: false }
  }
  const record = asRecord(parsed)
  if (!record) {
    return { content, changed: false }
  }
  const hooks = asRecord(record.hooks)
  if (!hooks) {
    return { content, changed: false }
  }
  let changed = false
  const next: Record<string, unknown> = { ...hooks }
  for (const [event, value] of Object.entries(hooks)) {
    const groups = parseGroups(value)
    if (groups === null) {
      continue
    }
    const filteredGroups = groups
      .map((group) => ({
        hooks: group.hooks.filter((handler) => !isOwnedCodaHookCommand(handlerCommand(handler)))
      }))
      .filter((group) => group.hooks.length > 0)
    if (filteredGroups.length !== groups.length) {
      next[event] = filteredGroups
      changed = true
    }
  }
  return { content: JSON.stringify({ ...record, hooks: next }, null, 2), changed }
}

function parseGroups(value: unknown): readonly CodaHookGroup[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const groups: CodaHookGroup[] = []
  for (const entry of value) {
    if (!isRecord(entry) || !Array.isArray(entry.hooks)) {
      return null
    }
    const handlers: CodaHookCommandHandler[] = []
    for (const handler of entry.hooks) {
      if (typeof handler === 'string') {
        handlers.push(handler)
      } else if (isRecord(handler) && typeof handler.command === 'string') {
        handlers.push({ command: handler.command })
      } else {
        return null
      }
    }
    groups.push({ hooks: handlers })
  }
  return groups
}

export function handlerCommand(handler: CodaHookCommandHandler): string {
  return typeof handler === 'string' ? handler : handler.command
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

// Match only the owned script name (any platform suffix), never a substring of the command.
function isOwnedCodaHookCommand(command: string): boolean {
  const normalized = command.replaceAll('\\', '/')
  return /(?:^|'|"| )agent-hooks\/coda-hook\.(?:cmd|ps1|sh)(?:'|"|$)/.test(normalized)
}
