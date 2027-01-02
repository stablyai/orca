import type { DshUsagePersistedFile } from './types'
import { listDshSessionLogs } from './dsh-session-log-discovery'
import { readDshUsageFile } from './dsh-usage-record-parser'

function validSource(file: DshUsagePersistedFile): boolean {
  return (
    typeof file?.sessionId === 'string' &&
    (file.parentSession === null || typeof file.parentSession === 'string') &&
    (file.cwd === null || typeof file.cwd === 'string') &&
    (file.createdAt === null || Number.isFinite(file.createdAt)) &&
    Array.isArray(file.events) &&
    file.events.every(
      (e) =>
        (e?.eventId === null || typeof e?.eventId === 'string') &&
        Number.isSafeInteger(e.ordinal) &&
        typeof e.timestamp === 'string' &&
        Number.isFinite(Date.parse(e.timestamp)) &&
        (e.model === null || typeof e.model === 'string') &&
        [e.inputTokens, e.cachedInputTokens, e.cacheCreationTokens, e.outputTokens].every(
          (n) => Number.isSafeInteger(n) && n >= 0
        ) &&
        e.cachedInputTokens + e.cacheCreationTokens <= e.inputTokens &&
        e.totalTokens === e.inputTokens + e.outputTokens
    )
  )
}

export async function readDshUsageSources(
  previous: DshUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  sessionsDir?: string
) {
  const logs = await listDshSessionLogs(sessionsDir)
  const cached = new Map(previous.filter(validSource).map((file) => [file.path, file]))
  const processedFiles: DshUsagePersistedFile[] = []
  for (const log of logs) {
    const prior = cached.get(log.path)
    if (prior && prior.size === log.size && prior.mtimeMs === log.mtimeMs) {
      processedFiles.push(prior)
      continue
    }
    // Only successfully read files can claim events, including fork prefixes.
    const file = await readDshUsageFile(log).catch(() => null)
    if (file) {
      processedFiles.push(file)
    }
    onFilesScanned?.(1)
  }
  return processedFiles
}
