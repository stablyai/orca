// Per-environment durable offline outbound mention listings, matching Desktop's one-key-per-server
// pattern so concurrent WebViews never clobber another server's rows.
import * as z from 'zod'
import { botMentionServer } from '#shared/bots/chats/bot-mention-targets'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  encodeDeviceStoreValue
} from '../../device-store/device-store-value-codec'
import { keptServerBotStore as deviceStore } from './kept-server-bot-store'
import {
  keptBotsGeneration,
  keptBotsRevoked,
  keptBotsUsable,
  keptRecordOf,
  keptSlot,
  subscribeKeptBotsFence
} from './kept-server-bot-listings'

const MENTION_LISTING_KEY_PREFIX = 'bots.mentionListing.v1|'
const SERVER_LISTING_KEY_PREFIX = 'bots.serverListing.v1|'

export type KeptMentionBot = { id: string; name: string; paused: boolean }

const mentionBotShape = { id: z.string().min(1), name: z.string(), paused: z.boolean() }
const mentionRecordSchema = z.object({
  v: z.literal(1),
  installationId: z.string().min(1),
  bots: z.array(z.object(mentionBotShape))
})
const serverListingFallbackSchema = z.looseObject({
  kind: z.literal('listed'),
  hostId: z.string().min(1),
  installationId: z.string().min(1),
  createRefusal: z.string().optional(),
  bots: z.array(z.looseObject(mentionBotShape))
})

export const mentionListingStoreKey = (execHostId: ExecutionHostId): string =>
  `${MENTION_LISTING_KEY_PREFIX}${execHostId}`

const encodeKeptMention = (record: string | null): string | null => {
  const value = record === null ? null : encodeDeviceStoreValue(record, 0)
  return value !== null && value.length > DEVICE_STORE_MAX_VALUE_LENGTH ? null : value
}

type DirtyEntry = { value: string | null; generation: number }
const stored = new Map<string, string | null>()
const storedInst = new Map<string, string | null>()
const knownExecs = new Map<string, Set<ExecutionHostId>>()
const dirty = new Map<string, Map<ExecutionHostId, DirtyEntry>>()
const scheduled = new Set<string>()
const writeChains = new Map<string, Promise<void>>()
const hostGenerations = new Map<string, number>()

const noteKnown = (pairedHostId: string, generation: number): Set<ExecutionHostId> => {
  hostGenerations.set(pairedHostId, generation)
  let set = knownExecs.get(pairedHostId)
  if (!set) {
    set = new Set()
    knownExecs.set(pairedHostId, set)
  }
  return set
}

subscribeKeptBotsFence(() => {
  for (const [pairedHostId, generation] of hostGenerations) {
    if (keptBotsRevoked(pairedHostId) || keptBotsGeneration(pairedHostId) !== generation) {
      const prefix = `${pairedHostId}\n`
      for (const key of [...stored.keys(), ...storedInst.keys()]) {
        if (key.startsWith(prefix)) {
          stored.delete(key)
          storedInst.delete(key)
        }
      }
      knownExecs.delete(pairedHostId)
      dirty.delete(pairedHostId)
      scheduled.delete(pairedHostId)
      hostGenerations.delete(pairedHostId)
    }
  }
})

function flushMentionHost(pairedHostId: string): void {
  scheduled.delete(pairedHostId)
  const batch = dirty.get(pairedHostId)
  if (!batch?.size) {
    return
  }
  dirty.delete(pairedHostId)
  const prev = writeChains.get(pairedHostId) ?? Promise.resolve()
  const settled = prev
    .then(async () => {
      const ops = [...batch].flatMap(([exec, { value, generation }]) => {
        const at = keptSlot(pairedHostId, exec)
        return !keptBotsUsable(pairedHostId, generation) ||
          (stored.has(at) && stored.get(at) === value)
          ? []
          : [
              {
                exec,
                key: mentionListingStoreKey(exec),
                value: encodeKeptMention(value),
                raw: value,
                generation
              }
            ]
      })
      const store = ops.length ? await deviceStore().catch(() => null) : null
      const usable = store ? ops.filter((op) => keptBotsUsable(pairedHostId, op.generation)) : []
      if (!store || !usable.length) {
        return
      }
      const res = await store
        .write(
          pairedHostId,
          'cache',
          usable.map(({ key, value }) => ({ key, value }))
        )
        .catch(() => ({ written: false as const, refusal: 'unavailable' as const }))
      for (const op of usable) {
        const at = keptSlot(pairedHostId, op.exec)
        if (res.written && keptBotsUsable(pairedHostId, op.generation)) {
          stored.set(at, op.raw)
        } else if (!res.written) {
          stored.delete(at)
        }
      }
    })
    .finally(() => {
      if (writeChains.get(pairedHostId) === settled) {
        writeChains.delete(pairedHostId)
      }
    })
  writeChains.set(pairedHostId, settled)
}

function queueMentionWrite(
  pairedHostId: string,
  exec: ExecutionHostId,
  value: string | null,
  installationId: string | null,
  generation: number
): void {
  const at = keptSlot(pairedHostId, exec)
  const hostDirty = dirty.get(pairedHostId)
  if (!hostDirty?.has(exec) && stored.has(at) && stored.get(at) === value) {
    storedInst.set(at, installationId)
    return
  }
  const map = hostDirty ?? new Map<ExecutionHostId, DirtyEntry>()
  if (!hostDirty) {
    dirty.set(pairedHostId, map)
  }
  map.set(exec, { value, generation })
  storedInst.set(at, installationId)
  if (!scheduled.has(pairedHostId)) {
    scheduled.add(pairedHostId)
    queueMicrotask(() => flushMentionHost(pairedHostId))
  }
}

/** Persists a confirmed complete verified outbound server bot list, or deletes the key when empty. */
export function keepMentionBotListing(
  pairedHostId: string,
  exec: ExecutionHostId,
  installationId: string,
  bots: readonly KeptMentionBot[]
): void {
  const inst = installationId.trim()
  const generation = keptBotsGeneration(pairedHostId)
  if (!pairedHostId || !exec || !inst || !keptBotsUsable(pairedHostId, generation)) {
    return
  }
  noteKnown(pairedHostId, generation).add(exec)
  const rows = bots.flatMap((b) => (b.id ? [{ id: b.id, name: b.name, paused: b.paused }] : []))
  const raw = rows.length ? JSON.stringify({ v: 1, installationId: inst, bots: rows }) : null
  const value = raw !== null && encodeKeptMention(raw) === null ? null : raw
  queueMentionWrite(pairedHostId, exec, value, value ? inst : null, generation)
}

/** Drops per-environment mention keys on confirmed removal, revocation, or re-pair from live relay hosts. */
export function reconcileMentionListingsWithRelayHosts(
  pairedHostId: string,
  relayHosts: readonly MobileRelayHost[]
): void {
  const generation = keptBotsGeneration(pairedHostId)
  if (!pairedHostId || !keptBotsUsable(pairedHostId, generation)) {
    return
  }
  const liveByExec = new Map<ExecutionHostId, string | null>()
  for (const h of relayHosts) {
    if (botMentionServer(h.hostId)) {
      liveByExec.set(h.hostId, h.installationId?.trim() || null)
    }
  }
  const known = noteKnown(pairedHostId, generation)
  for (const exec of known) {
    if (!liveByExec.has(exec)) {
      known.delete(exec)
      queueMentionWrite(pairedHostId, exec, null, null, generation)
    } else {
      const liveInst = liveByExec.get(exec)!
      const prevInst = storedInst.get(keptSlot(pairedHostId, exec))
      if (prevInst && (!liveInst || prevInst !== liveInst)) {
        queueMentionWrite(pairedHostId, exec, null, null, generation)
      }
    }
  }
  for (const exec of liveByExec.keys()) {
    known.add(exec)
  }
}

function parseMentionRecord(raw: string, installationId: string): readonly KeptMentionBot[] | null {
  try {
    const parsed = mentionRecordSchema.safeParse(JSON.parse(raw))
    return parsed.success && parsed.data.installationId === installationId ? parsed.data.bots : null
  } catch {
    return null
  }
}

function parseServerListingFallback(
  raw: string,
  exec: ExecutionHostId,
  installationId: string
): readonly KeptMentionBot[] | null {
  try {
    const parsed = serverListingFallbackSchema.safeParse(JSON.parse(raw))
    if (
      !parsed.success ||
      parsed.data.hostId !== exec ||
      parsed.data.installationId !== installationId ||
      parsed.data.createRefusal === 'bots-off'
    ) {
      return null
    }
    return parsed.data.bots.map(({ id, name, paused }) => ({ id, name, paused }))
  } catch {
    return null
  }
}

/** Single batched cold read of per-env mention keys with read-only fallback to serverListing keys. */
export async function readKeptMentionBotListings(
  pairedHostId: string,
  targets: readonly { exec: ExecutionHostId; installationId: string }[]
): Promise<{
  status: 'ok' | 'unavailable'
  byExec: Map<ExecutionHostId, readonly KeptMentionBot[]>
}> {
  const byExec = new Map<ExecutionHostId, readonly KeptMentionBot[]>()
  if (!pairedHostId || targets.length === 0) {
    return { status: 'ok', byExec }
  }
  const generation = keptBotsGeneration(pairedHostId)
  if (!keptBotsUsable(pairedHostId, generation)) {
    return { status: 'unavailable', byExec }
  }
  if (dirty.get(pairedHostId)?.size) {
    flushMentionHost(pairedHostId)
  }
  await writeChains.get(pairedHostId)?.catch(() => undefined)
  const store = keptBotsUsable(pairedHostId, generation)
    ? await deviceStore().catch(() => null)
    : null
  if (!store || !keptBotsUsable(pairedHostId, generation)) {
    return { status: 'unavailable', byExec }
  }
  const keys = [
    ...targets.map((t) => mentionListingStoreKey(t.exec)),
    ...targets.map((t) => `${SERVER_LISTING_KEY_PREFIX}${t.exec}`)
  ]
  const read = await store.read(pairedHostId, 'cache', keys).catch(() => null)
  if (
    read?.status !== 'ok' ||
    read.values.length !== keys.length ||
    !keptBotsUsable(pairedHostId, generation)
  ) {
    return { status: 'unavailable', byExec }
  }
  const known = noteKnown(pairedHostId, generation)
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!
    const at = keptSlot(pairedHostId, t.exec)
    known.add(t.exec)
    const mentionRaw = keptRecordOf(read.values[i])
    if (mentionRaw !== null) {
      const bots = parseMentionRecord(mentionRaw, t.installationId)
      if (bots !== null) {
        if (!stored.has(at)) {
          stored.set(at, mentionRaw)
        }
        storedInst.set(at, t.installationId)
        if (bots.length > 0) {
          byExec.set(t.exec, bots)
        }
        continue
      }
    } else if (!stored.has(at)) {
      stored.set(at, null)
    }
    const serverRaw = keptRecordOf(read.values[targets.length + i])
    const fallback =
      serverRaw !== null ? parseServerListingFallback(serverRaw, t.exec, t.installationId) : null
    if (fallback !== null) {
      storedInst.set(at, t.installationId)
      if (fallback.length > 0) {
        byExec.set(t.exec, fallback)
      }
    }
  }
  return { status: 'ok', byExec }
}
