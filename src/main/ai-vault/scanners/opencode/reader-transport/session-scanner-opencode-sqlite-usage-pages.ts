import { validCall } from '../../../../antigravity-usage/measured-calls'
import {
  encodeOpenCodeSqliteFrame,
  OPENCODE_SQLITE_RESPONSE_MAX_BYTES
} from './session-scanner-opencode-sqlite-process-framing'

// Keep a single SQLite snapshot and deadline across all frames for one request.
export function sendUsagePages(
  id: number,
  value: unknown,
  send: (line: string) => void,
  limit = OPENCODE_SQLITE_RESPONSE_MAX_BYTES
) {
  if (
    !value ||
    typeof value !== 'object' ||
    !('calls' in value) ||
    !Array.isArray(value.calls) ||
    !('ancestorIds' in value) ||
    !Array.isArray(value.ancestorIds)
  ) {
    throw new Error('Invalid Antigravity usage result.')
  }
  let offset = 0
  let page: string[] = []
  let bytes = 0
  const flush = () => {
    if (!page.length) {
      return
    }
    send(`{"id":${id},"usageOffset":${offset},"items":[${page.join(',')}]}\n`)
    offset += page.length
    page = []
    bytes = 0
  }
  // Account for the envelope even at the largest safe request ID and offset.
  const budget =
    limit -
    Buffer.byteLength(
      encodeOpenCodeSqliteFrame(
        { id, usageOffset: value.calls.length + value.ancestorIds.length, items: [] },
        limit
      )
    )
  for (const items of [value.calls, value.ancestorIds]) {
    for (const item of items) {
      const line = JSON.stringify(item)
      const size = Buffer.byteLength(line)
      if (size > budget) {
        throw new Error('Antigravity reading exceeds the SQLite frame limit.')
      }
      if (bytes + size > budget) {
        flush()
      }
      page.push(line)
      bytes += size + 1
    }
  }
  flush()
  return { usageCount: value.calls.length, ancestorCount: value.ancestorIds.length }
}

export function createUsagePageReader(id: number) {
  const calls: unknown[] = []
  const ancestorIds: string[] = []
  return (frame: unknown) => {
    if (!frame || typeof frame !== 'object' || !('id' in frame) || frame.id !== id) {
      throw new Error('Unexpected Antigravity response ID.')
    }
    if ('usageOffset' in frame) {
      if (
        frame.usageOffset !== calls.length + ancestorIds.length ||
        !('items' in frame) ||
        !Array.isArray(frame.items) ||
        !frame.items.length
      ) {
        throw new Error('Invalid Antigravity usage page.')
      }
      for (const item of frame.items) {
        if (typeof item === 'string') {
          ancestorIds.push(item)
        } else if (!ancestorIds.length && validCall(item)) {
          calls.push(item)
        } else {
          throw new Error('Invalid Antigravity usage item.')
        }
      }
      return null
    }
    if ('ok' in frame && frame.ok === false) {
      return frame
    }
    const value = 'value' in frame && frame.value
    if (
      !('ok' in frame) ||
      frame.ok !== true ||
      !value ||
      typeof value !== 'object' ||
      !('usageCount' in value) ||
      value.usageCount !== calls.length ||
      !('ancestorCount' in value) ||
      value.ancestorCount !== ancestorIds.length
    ) {
      throw new Error('Incomplete Antigravity usage response.')
    }
    return { id, ok: true, value: { calls, ancestorIds } }
  }
}
