// Per-environment durable offline outbound mention listings, matching Desktop's one-key-per-server
// pattern so separate servers never overwrite each other.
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
const READ_UNAVAILABLE = { status: 'unavailable' } as const
const WRITE_UNAVAILABLE = { written: false, refusal: 'unavailable' } as const

export type KeptMentionBot = { id: string; name: string; paused: boolean }
type DeleteOpts = { onlyIfInstallationId?: string; forRevoked?: true }
type PendingOp =
  | { kind: 'keep'; installationId: string; bots: readonly KeptMentionBot[]; generation: number }
  | ({ kind: 'delete'; generation: number } & DeleteOpts)
type WriteOp = {
  exec: ExecutionHostId
  key: string
  value: string | null
  generation: number
  forRevoked?: true
}

const mentionRecordSchema = z.object({
  v: z.literal(1),
  installationId: z.string().min(1),
  bots: z.array(z.object({ id: z.string().min(1), name: z.string(), paused: z.boolean() }))
})

function parseMentionRecord(rawEncoded: string | null) {
  const raw = keptRecordOf(rawEncoded)
  if (raw === null) {
    return null
  }
  try {
    const res = mentionRecordSchema.safeParse(JSON.parse(raw))
    return res.success ? res.data : null
  } catch {
    return null
  }
}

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

const lastKept = new Map<string, { bots: readonly KeptMentionBot[]; installationId: string }>()
const storedInst = new Map<string, string | null>()
const confirmedInst = new Map<string, string>()
const revokedCleaned = new Set<string>()
const knownExecs = new Map<string, Set<ExecutionHostId>>()
const pending = new Map<string, Map<ExecutionHostId, PendingOp>>()
const scheduled = new Set<string>()
const flushing = new Map<string, Promise<void>>()
const hostGenerations = new Map<string, number>()

const noteKnown = (pairedHostId: string, generation: number): Set<ExecutionHostId> => {
  hostGenerations.set(pairedHostId, generation)
  let set = knownExecs.get(pairedHostId)
  if (!set) {
    knownExecs.set(pairedHostId, (set = new Set()))
  }
  return set
}

const markRevokedCleanedIfIdle = (pairedHostId: string, exec: ExecutionHostId, gen: number) => {
  const at = keptSlot(pairedHostId, exec)
  if (
    keptBotsUsable(pairedHostId, gen) &&
    !pending.get(pairedHostId)?.has(exec) &&
    !lastKept.has(at) &&
    !confirmedInst.has(at)
  ) {
    revokedCleaned.add(at)
  }
}

const clearSlot = (key: string) =>
  void (
    lastKept.delete(key),
    storedInst.delete(key),
    confirmedInst.delete(key),
    revokedCleaned.delete(key)
  )

subscribeKeptBotsFence(() => {
  for (const [pairedHostId, generation] of hostGenerations) {
    if (!keptBotsRevoked(pairedHostId) && keptBotsGeneration(pairedHostId) === generation) {
      continue
    }
    const prefix = `${pairedHostId}\n`
    for (const s of [lastKept, storedInst, confirmedInst, revokedCleaned]) {
      s.forEach((_v, key) => void (key.startsWith(prefix) && clearSlot(key)))
    }
    ;[knownExecs, pending, scheduled, hostGenerations].forEach((m) => m.delete(pairedHostId))
  }
})

function startFlush(pairedHostId: string): Promise<void> {
  scheduled.delete(pairedHostId)
  const active = flushing.get(pairedHostId)
  if (active || !pending.get(pairedHostId)?.size) {
    return active ?? Promise.resolve()
  }
  const run = (async () => {
    for (let batch = pending.get(pairedHostId); batch?.size; batch = pending.get(pairedHostId)) {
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
      const writeOps: WriteOp[] = []
      for (let i = 0; i < usable.length; i += 1) {
        const [exec, op] = usable[i]!
        // Defer superseded keys to the next loop pass so newer updates never get clobbered.
        if (!keptBotsUsable(pairedHostId, op.generation) || pending.get(pairedHostId)?.has(exec)) {
          continue
        }
        const existing = current.values[i] ?? null
        if (op.kind === 'delete') {
          if (existing === null) {
            void (op.forRevoked && markRevokedCleanedIfIdle(pairedHostId, exec, op.generation))
          } else if (
            op.onlyIfInstallationId === undefined ||
            parseMentionRecord(existing)?.installationId === op.onlyIfInstallationId
          ) {
            writeOps.push({
              exec,
              key: keys[i]!,
              value: null,
              generation: op.generation,
              ...(op.forRevoked ? { forRevoked: true } : {})
            })
          }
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
        if (encoded !== null || existing !== null) {
          writeOps.push({ exec, key: keys[i]!, value: encoded, generation: op.generation })
        }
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
      writeOps.forEach((op) => {
        if (!res.written) {
          lastKept.delete(keptSlot(pairedHostId, op.exec))
        } else if (op.forRevoked) {
          markRevokedCleanedIfIdle(pairedHostId, op.exec, op.generation)
        }
      })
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

/** Drops per-environment mention keys when a known server is removed, revoked, or re-paired. */
export function reconcileMentionListingsWithRelayHosts(
  pairedHostId: string,
  relayHosts: readonly MobileRelayHost[]
): void {
  const generation = keptBotsGeneration(pairedHostId)
  if (!pairedHostId || !keptBotsUsable(pairedHostId, generation)) {
    return
  }
  const liveByExec = new Map<ExecutionHostId, { inst: string | null; ready: boolean }>()
  for (const h of relayHosts) {
    if (botMentionServer(h.hostId)) {
      liveByExec.set(h.hostId, {
        inst: h.installationId?.trim() || null,
        ready: h.relay === 'ready'
      })
    }
  }
  const known = noteKnown(pairedHostId, generation)
  const dropKey = (exec: ExecutionHostId, at: string, opts?: DeleteOpts) => {
    storedInst.delete(at)
    lastKept.delete(at)
    enqueueOp(pairedHostId, exec, { kind: 'delete', generation, ...opts })
  }
  for (const exec of known) {
    if (!liveByExec.has(exec)) {
      const at = keptSlot(pairedHostId, exec)
      known.delete(exec)
      clearSlot(at)
      enqueueOp(pairedHostId, exec, { kind: 'delete', generation })
    }
  }
  for (const [exec, { inst: liveInst, ready }] of liveByExec) {
    known.add(exec)
    const at = keptSlot(pairedHostId, exec)
    if (liveInst === null) {
      confirmedInst.delete(at)
      if (!ready && !revokedCleaned.has(at)) {
        dropKey(exec, at, { forRevoked: true })
      }
    } else {
      revokedCleaned.delete(at)
      confirmedInst.set(at, liveInst)
      const prevInst = storedInst.get(at)
      if (prevInst && prevInst !== liveInst) {
        dropKey(exec, at, { onlyIfInstallationId: prevInst })
      }
    }
  }
}

/** Single-pass batched cold read of per-server mention listings. */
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
  const mentionKeys = targets.map((t) => mentionListingStoreKey(t.exec))
  const pass1 = store
    ? await store.read(pairedHostId, 'cache', mentionKeys).catch(() => null)
    : null
  if (
    pass1?.status !== 'ok' ||
    pass1.values.length !== mentionKeys.length ||
    !keptBotsUsable(pairedHostId, generation)
  ) {
    return { status: 'unavailable', byExec }
  }
  const known = noteKnown(pairedHostId, generation)
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!
    const at = keptSlot(pairedHostId, t.exec)
    known.add(t.exec)
    const parsed = pass1.values[i] != null ? parseMentionRecord(pass1.values[i]!) : null
    if (!parsed) {
      continue
    }
    const isPending = Boolean(pending.get(pairedHostId)?.has(t.exec))
    if (parsed.installationId !== t.installationId) {
      if (
        confirmedInst.get(at) === t.installationId &&
        !isPending &&
        storedInst.get(at) !== t.installationId &&
        lastKept.get(at)?.installationId !== t.installationId
      ) {
        void (storedInst.delete(at), lastKept.delete(at))
        enqueueOp(pairedHostId, t.exec, {
          kind: 'delete',
          generation,
          onlyIfInstallationId: parsed.installationId
        })
      }
      continue
    }
    void (!isPending && !lastKept.has(at) && storedInst.set(at, t.installationId))
    void (parsed.bots.length && byExec.set(t.exec, parsed.bots))
  }
  return { status: 'ok', byExec }
}
