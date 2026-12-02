// Coda stores hooks as JSON; rewrite the hooks object so user keys survive.
export type CodaHooksTable = Record<string, string | readonly string[]>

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
  const table: Record<string, string | readonly string[]> = {}
  for (const [event, value] of Object.entries(hooks)) {
    if (typeof value === 'string') {
      table[event] = value
    } else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
      table[event] = value as readonly string[]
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
    const value = hooks[event]
    const commands = typeof value === 'string' ? [value] : Array.isArray(value) ? value : []
    const userOwned = commands.filter((c) => !isCodaManagedCommand(String(c)))
    if (userOwned.length > 0) {
      userOwnedEvents.push(event)
    }
    next[event] = [...userOwned, managedCommand]
  }
  return {
    content: JSON.stringify({ ...record, hooks: next }, null, 2),
    userOwnedEvents
  }
}

export function removeCodaManagedHooks(
  content: string
): { content: string; changed: boolean } {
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
    const commands = Array.isArray(value) ? value : [value]
    const filtered = commands.filter((command) => !isCodaManagedCommand(String(command)))
    if (filtered.length !== commands.length) {
      next[event] = filtered
      changed = true
    }
  }
  return { content: JSON.stringify({ ...record, hooks: next }, null, 2), changed }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function isCodaManagedCommand(command: unknown): boolean {
  return (
    typeof command === 'string' &&
    command.replaceAll('\\', '/').includes('agent-hooks/coda-hook')
  )
}
