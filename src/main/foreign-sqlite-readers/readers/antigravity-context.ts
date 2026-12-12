import { lstatSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import type { AntigravityContextRead } from '../antigravity-context-result'

// agy 1.5 stores generation metadata as protobuf, including potentially large prompt bodies.
// Visit only the selected fields, skipping unrelated bytes (including signed 64-bit counters).
function fields(message: Uint8Array, ...wanted: number[]): Map<number, number | Uint8Array> {
  let pos = 0
  function varint(): number {
    let value = 0
    for (let shift = 0; shift < 70 && pos < message.length; shift += 7) {
      const byte = message[pos++]
      value += (byte & 127) * 2 ** shift
      if (byte < 128) {
        return value
      }
    }
    throw new Error('Invalid varint')
  }
  const found = new Map<number, number | Uint8Array>()
  while (pos < message.length) {
    const key = varint()
    if (key < 8 || key > 0xffffffff) {
      throw new Error('Invalid field')
    }
    const tag = key >>> 3
    const wire = key & 7
    const take = wanted.includes(tag)
    if (take && found.has(tag)) {
      throw new Error('Duplicate field')
    }
    if (wire === 0) {
      const value = varint()
      if (take) {
        found.set(tag, value)
      }
    } else if (wire === 2) {
      const size = varint()
      if (take) {
        found.set(tag, message.subarray(pos, pos + size))
      }
      pos += size
    } else if (!take && (wire === 1 || wire === 5)) {
      pos += wire === 1 ? 8 : 4
    } else {
      throw new Error('Unexpected wire type')
    }
    if (pos > message.length) {
      throw new Error('Truncated field')
    }
  }
  return found
}

function nested(value: number | Uint8Array | undefined): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error('Missing message')
  }
  return value
}

function count(value: number | Uint8Array | undefined): number {
  if (value === undefined) {
    return 0
  }
  if (typeof value !== 'number' || value > 0x7fffffff) {
    throw new Error('Invalid token count')
  }
  return value
}

function decode(data: Uint8Array): AntigravityContextRead['context'] {
  const generation = fields(nested(fields(data, 1).get(1)), 4, 9)
  // ACP used sums input, output, cache creation and cache hits. Only this total identifies
  // the corresponding response. The estimate below can differ even without compaction.
  const usage = fields(nested(generation.get(4)), 2, 3, 4, 5)
  const acpUsed =
    count(usage.get(2)) + count(usage.get(3)) + count(usage.get(4)) + count(usage.get(5))
  const stats = fields(nested(fields(nested(generation.get(9)), 10).get(10)), 1, 4)
  const used = count(stats.get(1)) // estimated_tokens_used
  const window = count(stats.get(4)) // max_context_tokens
  return acpUsed && used && window ? { acpUsed, used, window } : null
}

export function readAntigravityContext(dbPath: string): AntigravityContextRead {
  let db: SyncDatabase | undefined
  try {
    if (!lstatSync(dbPath).isFile()) {
      return { context: null }
    }
    db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true, timeout: 250 })
    db.pragma('trusted_schema = OFF')
    // Bound the blob before bringing it into JS. Never fall through to an older row.
    const row: unknown = db
      .prepare(
        "SELECT CASE WHEN typeof(data) = 'blob' AND length(data) BETWEEN 1 AND ? THEN data END AS data FROM gen_metadata ORDER BY idx DESC LIMIT 1"
      )
      .get(8 * 1024 * 1024)
    if (row && typeof row === 'object' && 'data' in row && row.data instanceof Uint8Array) {
      return { context: decode(row.data) }
    }
  } catch {
    // Missing, busy, or a different agy schema. No prompt content leaves this worker.
  } finally {
    db?.close()
  }
  return { context: null }
}
