import { z } from 'zod'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { usagePlans, type RearUsageGroup } from './rear-usage'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { deriveHostCacheKey } from '../mobile-web-shell/generations/host-cache-key'

export type RearSource = { hostId: string; marker: string; session: string }

export function rearSource(
  {
    id,
    endpoint,
    publicKeyB64,
    openedBy,
    pairingGeneration
  }: Pick<HostCatalogEntry, 'id' | 'endpoint' | 'publicKeyB64' | 'openedBy' | 'pairingGeneration'>,
  marker: string
): RearSource {
  // An endpoint edit can commit before the front process publishes a new marker.
  const session = deriveHostCacheKey(
    JSON.stringify([id, marker, endpoint, publicKeyB64, openedBy, pairingGeneration])
  )
  return { hostId: id, marker, session }
}

export function rearCacheKey(source: RearSource, kind: RearSummary['kind']) {
  return `rear.${kind}.v2.${source.session}`
}

// Keep a display projection separate from the live accounts and worktree query families.
// In particular, opaque provider ids, labels and agent rows must never enter storage.
const count = z.int().nonnegative()
const meter = z.object({
  model: z.enum(['Gemini', 'Claude / GPT', 'Claude', 'GPT', 'Fable', 'MCP']).nullable(),
  minutes: count,
  remaining: z.number().min(0).max(100),
  resetsAt: count.nullable()
})
const group = z.object({
  provider: z.enum(['claude', 'codex', 'antigravity']),
  plan: z.enum(usagePlans).nullable().catch(null),
  state: z.enum(['ready', 'loading', 'unsupported', 'unavailable', 'unverified', 'stale']),
  meters: z.array(meter).max(64)
})
const reading = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('usage'), groups: z.array(group).max(3) }),
  z.object({ kind: z.literal('tasks'), running: count, waiting: count, done: count, total: count })
])
const stored = z.object({ session: z.string(), at: count, data: reading })
export type RearReading = z.infer<typeof stored>
export type RearSummary = z.infer<typeof reading>

export function rearReading(session: string, at: number, data: RearSummary): RearReading | null {
  const parsed = stored.safeParse({ session, at, data })
  return parsed.success ? parsed.data : null
}

export function validReading(value: RearReading, now: number): boolean {
  const age = now - value.at
  if (age < 0) {
    return false
  }
  if (value.data.kind === 'tasks') {
    return age < 15 * 60_000
  }
  return (
    age < 24 * 60 * 60_000 &&
    value.data.groups.some((provider) =>
      provider.meters.some((entry) => entry.resetsAt === null || entry.resetsAt > now)
    )
  )
}

export function encodeRearReading(value: RearReading | null) {
  return value && encodeDeviceStoreValue(value)
}

export function readRearReading(
  raw: string | null,
  session: string,
  kind: RearSummary['kind'],
  now: number
) {
  if (!raw) {
    return null
  }
  const parsed = stored.safeParse(decodeDeviceStoreValue(raw))
  if (!parsed.success) {
    return null
  }
  const value = parsed.data
  return value.session === session && value.data.kind === kind && validReading(value, now)
    ? value
    : null
}

export function cachedGroups(data: RearSummary | undefined, now: number): RearUsageGroup[] {
  if (data?.kind !== 'usage') {
    return []
  }
  return data.groups.map((provider) => ({
    ...provider,
    meters: provider.meters
      .filter((entry) => entry.resetsAt === null || entry.resetsAt > now)
      .map((entry, index) => ({ ...entry, id: String(index) }))
  }))
}

export function readingTime(at: number) {
  const date = new Date(at)
  return [date.getHours(), date.getMinutes()]
    .map((value) => String(value).padStart(2, '0'))
    .join(':')
}
