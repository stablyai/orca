import { dshSessionIdFromFilePath } from '#shared/dsh-session-log'
import { hasErrorCode } from '#shared/errors/errno-code'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { consumeCompleteJsonlLines } from '../ai-vault/parsing/session-scanner-jsonl-reader'
import {
  dshModelLabel,
  dshTokenBuckets,
  isSupportedDshSessionVersion,
  parseDshSessionHeader
} from '../dsh/dsh-session-transcript'
import type { DshUsageEvent, DshUsageFile, DshUsagePersistedFile } from './types'

function usageEvent(record: Record<string, unknown>, index: number): DshUsageEvent | null {
  const data = asRecord(record.data)
  const usage = asRecord(data?.usage)
  if (!data || !usage || typeof record.time !== 'number') {
    return null
  }
  const date = new Date(record.time)
  if (!Number.isFinite(date.getTime())) {
    return null
  }
  const buckets = dshTokenBuckets(usage)
  if (Object.values(buckets).some((n) => !Number.isSafeInteger(n) || n < 0)) {
    return null
  }
  const { outputTokens, cacheReadTokens, cacheWriteTokens } = buckets
  const inputTokens = buckets.inputTokens + cacheReadTokens + cacheWriteTokens
  const totalTokens = inputTokens + outputTokens
  if (!Number.isSafeInteger(totalTokens) || !totalTokens) {
    return null
  }
  const message = asRecord(data.message)
  const model = dshModelLabel(asRecord(message?.source))
  return {
    eventId: extractString(message?.id) ?? extractString(data.id) ?? extractString(record.id),
    ordinal:
      typeof record.seq === 'number' && Number.isSafeInteger(record.seq) ? record.seq : index,
    timestamp: date.toISOString(),
    model,
    inputTokens,
    cachedInputTokens: cacheReadTokens,
    cacheCreationTokens: cacheWriteTokens,
    outputTokens,
    totalTokens
  }
}

export async function readDshUsageFile(info: DshUsageFile): Promise<DshUsagePersistedFile | null> {
  let session: DshUsagePersistedFile | null = null
  let skip = false
  const onLine = (line: string): void => {
    if (session && !line.includes('assistant/message')) {
      return
    }
    const record = parseJsonObject(line)
    if (!record) {
      return
    }
    if (!session) {
      const header = parseDshSessionHeader(record)
      // Match Session History: ordinary forks count, delegated sessions do not.
      if (!header || header.subagent || !isSupportedDshSessionVersion(header.version)) {
        skip = true
        return
      }
      session = {
        ...info,
        parentSession: extractString(record.parentSession),
        sessionId: header.id ?? dshSessionIdFromFilePath(info.path),
        createdAt: header.createdAt,
        cwd: header.cwd,
        events: []
      }
    } else if (record.type === 'assistant/message') {
      const event = usageEvent(record, session.events.length)
      if (event) {
        session.events.push(event)
      }
    }
  }
  try {
    const result = await consumeCompleteJsonlLines({
      path: info.path,
      start: 0,
      end: info.size - 1,
      onLine,
      shouldStop: () => skip
    })
    if (result.trailingPartialLine) {
      onLine(result.trailingPartialLine)
    }
  } catch (error) {
    // A growing last frame may end mid-record. Reparse on the next size change.
    if (!hasErrorCode(error, 'Z_BUF_ERROR')) {
      throw error
    }
  }
  return session
}
