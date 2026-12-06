import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { WakaTimeActivityEvent } from '../../shared/wakatime/wakatime-types'
import { getWakaTimeResourcesDir } from './wakatime-config-file'

const MAX_PERSISTED_HEARTBEATS = 200

function getPendingQueuePath(): string {
  return join(getWakaTimeResourcesDir(), 'orca-pending-heartbeats.json')
}

function isPersistedEvent(value: unknown): value is WakaTimeActivityEvent {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'entity' in value &&
    typeof value.entity === 'string' &&
    'entityType' in value &&
    typeof value.entityType === 'string' &&
    'category' in value &&
    typeof value.category === 'string' &&
    'source' in value &&
    typeof value.source === 'string'
  )
}

export async function savePendingWakaTimeHeartbeats(
  events: readonly WakaTimeActivityEvent[]
): Promise<void> {
  if (events.length === 0) {
    return
  }
  const filePath = getPendingQueuePath()
  const existing = await loadAndClearPendingWakaTimeHeartbeats()
  const merged = [...existing, ...events].slice(-MAX_PERSISTED_HEARTBEATS)
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(merged), 'utf8')
}

export async function loadAndClearPendingWakaTimeHeartbeats(): Promise<WakaTimeActivityEvent[]> {
  const filePath = getPendingQueuePath()
  try {
    const raw = await readFile(filePath, 'utf8')
    await rm(filePath, { force: true }).catch(() => {})
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isPersistedEvent) : []
  } catch {
    return []
  }
}
