/** Engines before the dispatcher reported its cap leave `maxConcurrent` out: read it as null. */
export function parseMachine(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return value
  }
  const cap = 'maxConcurrent' in value ? value.maxConcurrent : undefined
  const valid = typeof cap === 'number' && Number.isInteger(cap) && cap > 0
  return { ...value, maxConcurrent: valid ? cap : null }
}

export const PARSE_RESULT: Record<string, (result: unknown) => unknown> = {
  'machines.list': (result) => (Array.isArray(result) ? result.map(parseMachine) : result),
  'machines.get': parseMachine,
  'machines.register': parseMachine,
  'machines.setRunAgents': parseMachine,
  'machines.seen': parseMachine
}
