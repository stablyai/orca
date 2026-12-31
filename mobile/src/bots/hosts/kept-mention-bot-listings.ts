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
import { readPageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import { readPageHostProfile } from '../../mobile-web-shell/bridge/page-lifecycle/page-host-profile'
import { readPageDeviceStore } from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import { keptServerBotStore, type KeptServerBotStore } from './kept-server-bot-store'
import {
  keptBotsGeneration,
  keptBotsRevoked,
  keptBotsUsable,
  keptRecordOf,
  keptSlot,
  subscribeKeptBotsFence
} from './kept-server-bot-listings'

const MENTION_KEY_PREFIX = 'bots.mentionListing.v1|'
const SERVER_KEY_PREFIX = 'bots.serverListing.v1|'
const READ_UNAVAILABLE = { status: 'unavailable' } as const
const WRITE_UNAVAILABLE = { written: false, refusal: 'unavailable' } as const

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
  `${MENTION_KEY_PREFIX}${execHostId}`

const pageStore = (hostId: string) =>
  readPageComputers()?.storeOf(hostId) ??
  (readPageComputers() === null && readPageHostProfile()?.id === hostId
    ? readPageDeviceStore()
    : null)

const pageMentionStore: KeptServerBotStore = {
  async read(hostId, table, keys) {
    const c = readPageComputers()
    const store = c ? (c.storeOf(hostId) ?? (await c.openStore(hostId))) : pageStore(hostId)
    return store ? store.read(table, keys) : READ_UNAVAILABLE
  },
  async write(hostId, table, ops) {
    const store = pageStore(hostId)
    if (!store) {
      return WRITE_UNAVAILABLE
    }
    const res = await store.write(table, ops)
    return res.written
      ? res
      : { written: false, refusal: res.refusal === 'bad-key' ? 'unavailable' : res.refusal }
  }
}

const mentionDeviceStore = (): Promise<KeptServerBotStore | null> =>
  readPageComputers() !== null || readPageDeviceStore() !== null
    ? Promise.resolve(pageMentionStore)
    : keptServerBotStore()

const encodeKeptMention = (record: string): string | null => {
  const value = encodeDeviceStoreValue(record, 0)
  return value.length > DEVICE_STORE_MAX_VALUE_LENGTH ? null : value
}

type PendingOp =
  | { kind: 'keep'; installationId: string; bots: readonly KeptMentionBot[]; generation: number }
  | { kind: 'delete'; generation: number }

const lastKept = new Map<string, { bots: readonly KeptMentionBot[]; installationId: string }>()
const storedInst = new Map<string, string | null>()
const revokedCleaned = new Set<string>()
const knownExecs = new Map<string, Set<ExecutionHostId>>()
const pending = new Map<string, Map<ExecutionHostId, PendingOp>>()
const scheduled = new Set<string>()
const flushing = new Map<string, Promise<void>>()
const hostGenerations = new Map<string, number>()

const noteKnown = (pairedHostId: string, generation: number): Set<ExecutionHostId> => {
  hostGenerations.set(pairedHostId, generation)
  let set = knownExecs.get(pairedHostId)
  void (!set && knownExecs.set(pairedHostId, (set = new Set())))
  return set!
}

subscribeKeptBotsFence(() => {
  for (const [pairedHostId, generation] of hostGenerations) {
    if (keptBotsRevoked(pairedHostId) || keptBotsGeneration(pairedHostId) !== generation) {
      const prefix = `${pairedHostId}\n`
      for (const key of [...lastKept.keys(), ...storedInst.keys(), ...revokedCleaned]) {
        if (key.startsWith(prefix)) {
          lastKept.delete(key)
          storedInst.delete(key)
          revokedCleaned.delete(key)
        }
      }
      knownExecs.delete(pairedHostId)
      pending.delete(pairedHostId)
      scheduled.delete(pairedHostId)
      hostGenerations.delete(pairedHostId)
    }
  }
})

function startFlush(pairedHostId: string): Promise<void> {
  scheduled.delete(pairedHostId)
  const active = flushing.get(pairedHostId)
  if (active) {
    return active
  }
  if (!pending.get(pairedHostId)?.size) {
    return Promise.resolve()
  }
  const run = (async () => {
    while (true) {
      const batch = pending.get(pairedHostId)
      if (!batch?.size) {
        break
      }
      pending.delete(pairedHostId)
      const entries = [...batch].filter(([, op]) => keptBotsUsable(pairedHostId, op.generation))
      const store = entries.length ? await mentionDeviceStore().catch(() => null) : null
      const usable = store
        ? entries.filter(([, op]) => keptBotsUsable(pairedHostId, op.generation))
        : []
      if (!store || !usable.length) {
        continue
      }
      const keys = usable.map(([exec]) => mentionListingStoreKey(exec))
      const current = await store.read(pairedHostId, 'cache', keys).catch(() => null)
      if (current?.status !== 'ok' || current.values.length !== keys.length) {
        usable.forEach(([exec]) => lastKept.delete(keptSlot(pairedHostId, exec)))
        continue
      }
      const writeOps: { exec: ExecutionHostId; key: string; value: string | null }[] = []
      for (let i = 0; i < usable.length; i += 1) {
        const [exec, op] = usable[i]!
        // Defer superseded keys to the next loop pass so newer updates never get clobbered.
        if (!keptBotsUsable(pairedHostId, op.generation) || pending.get(pairedHostId)?.has(exec)) {
          continue
        }
        const existing = current.values[i] ?? null
        if (op.kind === 'delete') {
          void (existing !== null && writeOps.push({ exec, key: keys[i]!, value: null }))
          continue
        }
        const rows = op.bots.flatMap((b) =>
          b.id ? [{ id: b.id, name: b.name, paused: b.paused }] : []
        )
        const nextRaw = JSON.stringify({ v: 1, installationId: op.installationId, bots: rows })
        if (keptRecordOf(existing) === nextRaw) {
          continue
        }
        const encoded = encodeKeptMention(nextRaw)
        void (
          (encoded !== null || existing !== null) &&
          writeOps.push({ exec, key: keys[i]!, value: encoded })
        )
      }
      if (!writeOps.length) {
        continue
      }
      const res = await store
        .write(
          pairedHostId,
          'cache',
          writeOps.map(({ key, value }) => ({ key, value }))
        )
        .catch(() => ({ written: false as const, refusal: 'unavailable' as const }))
      void (
        !res.written && writeOps.forEach((op) => lastKept.delete(keptSlot(pairedHostId, op.exec)))
      )
    }
  })().finally(() => {
    void (flushing.get(pairedHostId) === run && flushing.delete(pairedHostId))
    if (pending.get(pairedHostId)?.size && !scheduled.has(pairedHostId)) {
      scheduled.add(pairedHostId)
      queueMicrotask(() => void startFlush(pairedHostId))
    }
  })
  flushing.set(pairedHostId, run)
  return run
}

function enqueueOp(pairedHostId: string, exec: ExecutionHostId, op: PendingOp): void {
  let map = pending.get(pairedHostId)
  void (!map && pending.set(pairedHostId, (map = new Map())))
  map!.set(exec, op)
  if (!flushing.has(pairedHostId) && !scheduled.has(pairedHostId)) {
    scheduled.add(pairedHostId)
    queueMicrotask(() => void startFlush(pairedHostId))
  }
}

/** Persists a confirmed complete verified outbound server bot list (including confirmed empty). */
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
  const at = keptSlot(pairedHostId, exec)
  const prev = lastKept.get(at)
  if (prev && prev.bots === bots && prev.installationId === inst) {
    return
  }
  lastKept.set(at, { bots, installationId: inst })
  storedInst.set(at, inst)
  revokedCleaned.delete(at)
  noteKnown(pairedHostId, generation).add(exec)
  enqueueOp(pairedHostId, exec, { kind: 'keep', installationId: inst, bots, generation })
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
    void (botMentionServer(h.hostId) && liveByExec.set(h.hostId, h.installationId?.trim() || null))
  }
  const known = noteKnown(pairedHostId, generation)
  const dropKey = (exec: ExecutionHostId, at: string) => (
    storedInst.delete(at),
    lastKept.delete(at),
    enqueueOp(pairedHostId, exec, { kind: 'delete', generation })
  )
  for (const exec of known) {
    if (!liveByExec.has(exec)) {
      const at = keptSlot(pairedHostId, exec)
      void (known.delete(exec), revokedCleaned.delete(at), dropKey(exec, at))
    }
  }
  for (const [exec, liveInst] of liveByExec) {
    known.add(exec)
    const at = keptSlot(pairedHostId, exec)
    if (liveInst === null) {
      void (!revokedCleaned.has(at) && (revokedCleaned.add(at), dropKey(exec, at)))
    } else {
      revokedCleaned.delete(at)
      const prevInst = storedInst.get(at)
      void (prevInst && prevInst !== liveInst && dropKey(exec, at))
    }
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

/** Two-pass batched cold read: mention keys first, serverListing read-only fallback only on misses. */
export async function readKeptMentionBotListings(
  pairedHostId: string,
  targets: readonly { exec: ExecutionHostId; installationId: string }[]
): Promise<{
  status: 'ok' | 'unavailable'
  byExec: Map<ExecutionHostId, readonly KeptMentionBot[]>
}> {
  const byExec = new Map<ExecutionHostId, readonly KeptMentionBot[]>()
  if (!pairedHostId || !targets.length) {
    return { status: 'ok', byExec }
  }
  const generation = keptBotsGeneration(pairedHostId)
  if (!keptBotsUsable(pairedHostId, generation)) {
    return { status: 'unavailable', byExec }
  }
  void (pending.get(pairedHostId)?.size && startFlush(pairedHostId))
  await flushing.get(pairedHostId)?.catch(() => undefined)
  const store = keptBotsUsable(pairedHostId, generation)
    ? await mentionDeviceStore().catch(() => null)
    : null
  if (!store || !keptBotsUsable(pairedHostId, generation)) {
    return { status: 'unavailable', byExec }
  }
  const mentionKeys = targets.map((t) => mentionListingStoreKey(t.exec))
  const pass1 = await store.read(pairedHostId, 'cache', mentionKeys).catch(() => null)
  if (
    pass1?.status !== 'ok' ||
    pass1.values.length !== mentionKeys.length ||
    !keptBotsUsable(pairedHostId, generation)
  ) {
    return { status: 'unavailable', byExec }
  }
  const known = noteKnown(pairedHostId, generation)
  const misses: { exec: ExecutionHostId; installationId: string }[] = []
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!
    const at = keptSlot(pairedHostId, t.exec)
    known.add(t.exec)
    const rawEncoded = pass1.values[i]
    if (rawEncoded == null) {
      misses.push(t)
      continue
    }
    const mentionRaw = keptRecordOf(rawEncoded)
    let parsed: z.output<typeof mentionRecordSchema> | null = null
    if (mentionRaw !== null) {
      try {
        const res = mentionRecordSchema.safeParse(JSON.parse(mentionRaw))
        parsed = res.success ? res.data : null
      } catch {
        parsed = null
      }
    }
    if (!parsed) {
      continue
    }
    if (parsed.installationId !== t.installationId) {
      storedInst.delete(at)
      lastKept.delete(at)
      enqueueOp(pairedHostId, t.exec, { kind: 'delete', generation })
      misses.push(t)
      continue
    }
    storedInst.set(at, t.installationId)
    void (parsed.bots.length && byExec.set(t.exec, parsed.bots))
  }
  if (!misses.length) {
    return { status: 'ok', byExec }
  }
  const serverKeys = misses.map((t) => `${SERVER_KEY_PREFIX}${t.exec}`)
  const pass2 = await store.read(pairedHostId, 'cache', serverKeys).catch(() => null)
  if (
    pass2?.status !== 'ok' ||
    pass2.values.length !== serverKeys.length ||
    !keptBotsUsable(pairedHostId, generation)
  ) {
    return { status: 'unavailable', byExec }
  }
  for (let i = 0; i < misses.length; i += 1) {
    const t = misses[i]!
    const serverRaw = keptRecordOf(pass2.values[i])
    const fallback =
      serverRaw !== null ? parseServerListingFallback(serverRaw, t.exec, t.installationId) : null
    if (fallback !== null) {
      storedInst.set(keptSlot(pairedHostId, t.exec), t.installationId)
      void (fallback.length && byExec.set(t.exec, fallback))
    }
  }
  return { status: 'ok', byExec }
}
