// Coda's hooks are Claude-Code-compatible: each event maps to matcher groups whose `hooks` arrays
// hold `{command}` handlers. Orca's managed entry is a group with an empty matcher (all invocations)
// and a single handler, so user groups and user commands survive installs and removals.
export type CodaHookCommandHandler = ({ command: string } & Record<string, unknown>) | string
export type CodaHookGroup = { hooks: readonly CodaHookCommandHandler[] } & Record<string, unknown>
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
  // An absent hooks key is a fresh install; a present non-object (e.g. an array) is user data
  // we must not overwrite, so callers treat it as a parse failure.
  if (record.hooks !== undefined && !hooks) {
    return null
  }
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
): { content: string; userOwnedEvents: string[]; skippedMalformedEvents: string[] } {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return { content, userOwnedEvents: [], skippedMalformedEvents: [] }
  }
  const record = asRecord(parsed)
  if (!record) {
    return { content, userOwnedEvents: [], skippedMalformedEvents: [] }
  }
  const hooks = asRecord(record.hooks) ?? {}
  const next: Record<string, unknown> = { ...hooks }
  const userOwnedEvents: string[] = []
  const skippedMalformedEvents: string[] = []
  for (const event of events) {
    // Why: a malformed event is user data we can't interpret; replacing it would delete their hooks.
    if (hooks[event] !== undefined && parseGroups(hooks[event]) === null) {
      skippedMalformedEvents.push(event)
      continue
    }
    const groups = parseGroups(hooks[event]) ?? []
    const kept: CodaHookGroup[] = []
    let userOwned = false
    for (const group of groups) {
      const remaining = group.hooks.filter(
        (handler) => !isOwnedCodaHookCommand(handlerCommand(handler))
      )
      // Drop only groups whose every handler is Orca's; a mixed group keeps its user handlers.
      if (remaining.length > 0) {
        userOwned = true
        kept.push({ ...group, hooks: remaining })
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
    userOwnedEvents,
    skippedMalformedEvents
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
    let removedHandler = false
    const filteredGroups = groups
      .map((group) => {
        const remaining = group.hooks.filter((handler) => {
          if (isOwnedCodaHookCommand(handlerCommand(handler))) {
            removedHandler = true
            return false
          }
          return true
        })
        return remaining.length > 0 ? { ...group, hooks: remaining } : null
      })
      .filter((group) => group !== null)
    if (removedHandler) {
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
        handlers.push({ ...handler, command: handler.command })
      } else {
        return null
      }
    }
    groups.push({ ...entry, hooks: handlers })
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
// The directory boundary before agent-hooks admits absolute paths like /home/alice/.orca/agent-hooks/coda-hook.sh.
function isOwnedCodaHookCommand(command: string): boolean {
  const normalized = command.replaceAll('\\', '/')
  return /(?:^|'|"| |=|\/)agent-hooks\/coda-hook\.(?:cmd|ps1|sh)(?:'|"|$)/.test(normalized)
}
