import { isRuntimePathAbsolute } from '../../../../shared/file-access/cross-platform-path'
import { extractString } from '../../../../shared/text/trimmed-string'
import { sessionIdFromFileName } from '../../parsing/session-scanner-accumulator'

// Pi persists a file path as its native handle. Match the id its scanner and deletion index use.
export function journalHistorySessionId(provider: string, handle: unknown): string | null {
  const nativeId = extractString(handle)
  return provider === 'pi' && nativeId && isRuntimePathAbsolute(nativeId)
    ? sessionIdFromFileName(nativeId.replaceAll('\\', '/'))
    : nativeId
}
