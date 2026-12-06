import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export const REMOTE_AGENT_TOOL_VALUE_MAX_BYTES = 32 * 1024
export const REMOTE_AGENT_TOOL_STRING_MAX_CHARS = 8_192
export const REMOTE_AGENT_TOOL_MAX_ARRAY_ITEMS = 64
export const REMOTE_AGENT_TOOL_MAX_OBJECT_KEYS = 64
export const REMOTE_AGENT_TOOL_MAX_DEPTH = 8

const PRIORITY_KEYS = ['file_path', 'command', 'pattern', 'path', 'url', 'query', 'error']
const encoder = new TextEncoder()

export function boundRemoteToolValue(value: unknown): unknown {
  const ancestors = new Set<object>()
  const strings: {
    shrink: () => number
    length: number
  }[] = []
  function addString(value: string, assign: (shortened: string) => void): void {
    strings.push({
      shrink: () => {
        const shortened = `${sliceAtCodeUnitLimit(value, 256)}... [truncated]`
        assign(shortened)
        return (
          encoder.encode(JSON.stringify(value)).length -
          encoder.encode(JSON.stringify(shortened)).length
        )
      },
      length: value.length
    })
  }
  function sanitize(item: unknown, depth: number): unknown {
    if (typeof item === 'string') {
      return item.length > REMOTE_AGENT_TOOL_STRING_MAX_CHARS &&
        !(
          item.length <= REMOTE_AGENT_TOOL_STRING_MAX_CHARS + 15 && item.endsWith('... [truncated]')
        )
        ? `${sliceAtCodeUnitLimit(item, REMOTE_AGENT_TOOL_STRING_MAX_CHARS)}... [truncated]`
        : item
    }
    if (typeof item === 'number') {
      return Number.isFinite(item) ? item : null
    }
    if (typeof item === 'bigint') {
      return String(item)
    }
    if (item === null || typeof item !== 'object') {
      return item
    }
    if (ancestors.has(item)) {
      return '[circular]'
    }
    if (depth >= REMOTE_AGENT_TOOL_MAX_DEPTH) {
      return '[truncated:depth]'
    }
    ancestors.add(item)
    let result: Record<string, unknown> | unknown[]
    if (Array.isArray(item)) {
      result = item
        .slice(0, REMOTE_AGENT_TOOL_MAX_ARRAY_ITEMS)
        .map((entry) => sanitize(entry, depth + 1) ?? null)
      const array = result
      array.forEach((entry, key) => {
        if (typeof entry === 'string') {
          addString(entry, (shortened) => {
            array[key] = shortened
          })
        }
      })
    } else {
      result = {}
      const entries = Object.entries(item).filter(
        ([key, entry]) =>
          key !== '[truncatedKeys]' && !['undefined', 'function', 'symbol'].includes(typeof entry)
      )
      entries.sort(([a], [b]) => {
        const ai = PRIORITY_KEYS.indexOf(a)
        const bi = PRIORITY_KEYS.indexOf(b)
        return (ai === -1 ? PRIORITY_KEYS.length : ai) - (bi === -1 ? PRIORITY_KEYS.length : bi)
      })
      for (const [key, entry] of entries.slice(0, REMOTE_AGENT_TOOL_MAX_OBJECT_KEYS)) {
        const bounded = sanitize(entry, depth + 1)
        Object.defineProperty(result, key, {
          value: bounded,
          enumerable: true,
          writable: true,
          configurable: true
        })
        if (typeof bounded === 'string' && !PRIORITY_KEYS.includes(key)) {
          const object = result
          addString(bounded, (shortened) => {
            object[key] = shortened
          })
        }
      }
      const previousTruncated = '[truncatedKeys]' in item ? item['[truncatedKeys]'] : undefined
      const truncated =
        Math.max(0, entries.length - REMOTE_AGENT_TOOL_MAX_OBJECT_KEYS) +
        (typeof previousTruncated === 'number' && Number.isFinite(previousTruncated)
          ? previousTruncated
          : 0)
      if (truncated > 0 || typeof previousTruncated === 'number') {
        result['[truncatedKeys]'] = Math.max(0, truncated)
      }
    }
    ancestors.delete(item)
    return result
  }
  let bounded = sanitize(value, 0)
  const originalBytes = encoder.encode(JSON.stringify(bounded) ?? 'null').length
  let bytes = originalBytes
  for (const entry of strings.sort((a, b) => b.length - a.length)) {
    if (bytes <= REMOTE_AGENT_TOOL_VALUE_MAX_BYTES) {
      break
    }
    if (entry.length > 256) {
      bytes -= entry.shrink()
    }
  }
  if (
    encoder.encode(JSON.stringify(bounded) ?? 'null').length > REMOTE_AGENT_TOOL_VALUE_MAX_BYTES
  ) {
    bounded = { _truncated: true, originalBytes }
  }
  return bounded
}

export function boundRemoteAgentToolPayload<T extends { input: unknown; output?: unknown }>(
  payload: T
): T {
  return {
    ...payload,
    input: boundRemoteToolValue(payload.input),
    ...('output' in payload ? { output: boundRemoteToolValue(payload.output) } : {})
  }
}
