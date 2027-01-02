// Each paired server's last complete bot list, kept on the phone so `@` still offers its bots, dimmed,
// while it is away. One row per server, so a write carries one server and never replaces another's.
import * as z from 'zod'
import { isUploadAvatar } from '#shared/bot-avatar'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  decodeDeviceStoreValue,
  DEVICE_STORE_MAX_VALUE_LENGTH,
  encodeDeviceStoreValue
} from '../../device-store/device-store-value-codec'
import { readPageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import { readPageHostProfile } from '../../mobile-web-shell/bridge/page-lifecycle/page-host-profile'
import { readPageDeviceStore } from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import { phoneBotSchema, type PhoneBot } from '../core/host-bots-operations'
import { keptServerBotStore, type KeptServerBotStore } from './kept-server-bot-store'
import {
  keptBotsGeneration,
  keptBotsUsable,
  keptSlot,
  subscribeKeptBotsFence
} from './kept-server-bot-listings'

const READ_UNAVAILABLE = { status: 'unavailable' } as const
const WRITE_UNAVAILABLE = { written: false, refusal: 'unavailable' } as const

export type KeptMentionBot = Pick<
  PhoneBot,
  'id' | 'name' | 'paused' | 'avatar' | 'avatarColor' | 'avatarOutfit'
>

const { id, name, paused, avatar, avatarColor, avatarOutfit } = phoneBotSchema.shape
const recordSchema = z.object({
  installationId: z.string().min(1),
  bots: z.array(
    z
      .tuple([id, name, paused, avatar, avatarColor, avatarOutfit])
      .transform(([id, name, paused, avatar, avatarColor, avatarOutfit]): KeptMentionBot => ({
        id,
        name,
        paused,
        avatar,
        avatarColor,
        avatarOutfit
      }))
  )
})

const recordOf = (installationId: string, bots: readonly KeptMentionBot[]) => ({
  installationId,
  bots: bots.map((b) => [
    b.id,
    b.name,
    b.paused,
    // An upload's picture is on its server, so while that is away the bot shows its letter.
    isUploadAvatar(b.avatar) ? null : b.avatar,
    b.avatarColor ?? null,
    b.avatarOutfit ?? null
  ])
})

export const mentionListingStoreKey = (execHostId: ExecutionHostId): string =>
  `bots.mentionListing.v1|${execHostId}`

const pageStore = (hostId: string) =>
  readPageComputers()?.storeOf(hostId) ??
  (readPageComputers() === null && readPageHostProfile()?.id === hostId
    ? readPageDeviceStore(hostId)
    : null)

const pageMentionStore: KeptServerBotStore = {
  async read(hostId, table, keys) {
    const c = readPageComputers()
    const store = c ? (c.storeOf(hostId) ?? (await c.openStore(hostId))) : pageStore(hostId)
    return store ? store.read(table, keys) : READ_UNAVAILABLE
  },
  async write(hostId, table, ops) {
    const res = (await pageStore(hostId)?.write(table, ops)) ?? WRITE_UNAVAILABLE
    return !res.written && res.refusal === 'bad-key' ? WRITE_UNAVAILABLE : res
  }
}

const mentionDeviceStore = async (hostId: string): Promise<KeptServerBotStore | null> =>
  readPageComputers() !== null || readPageDeviceStore(hostId) !== null
    ? pageMentionStore
    : keptServerBotStore()

type Kept = { record: ReturnType<typeof recordOf>; text: string; generation: number }
// What this page last saved for each server, or found already saved.
const saved = new Map<string, Kept>()
const pending = new Map<string, Map<ExecutionHostId, Kept>>()
const flushing = new Map<string, Promise<void>>()
// A computer unpaired or revoked: every server is compared with the phone's copy again.
subscribeKeptBotsFence(() => saved.clear())

async function saveChanged(
  pairedHostId: string,
  batch: ReadonlyMap<ExecutionHostId, Kept>
): Promise<boolean> {
  const usable = ([, kept]: readonly [unknown, Kept]) =>
    keptBotsUsable(pairedHostId, kept.generation)
  const entries = [...batch].filter(usable)
  const store = entries.length ? await mentionDeviceStore(pairedHostId) : null
  const keys = entries.map(([exec]) => mentionListingStoreKey(exec))
  const current = await store?.read(pairedHostId, 'cache', keys)
  if (!store || current?.status !== 'ok') {
    return false
  }
  const ops = entries.flatMap((entry, i) => {
    const [row, { record, text }] = [current.values[i], entry[1]]
    if (!usable(entry) || (row && JSON.stringify(decodeDeviceStoreValue(row)) === text)) {
      return []
    }
    // Uncompressed, so a long list never stalls the JS thread; one over the cap removes the older row.
    const value = encodeDeviceStoreValue(record, 0)
    return [{ key: keys[i]!, value: value.length > DEVICE_STORE_MAX_VALUE_LENGTH ? null : value }]
  })
  return !ops.length || (await store.write(pairedHostId, 'cache', ops)).written
}

async function flush(pairedHostId: string): Promise<void> {
  // Lists that land together are saved together.
  await Promise.resolve()
  for (let batch = pending.get(pairedHostId); batch; batch = pending.get(pairedHostId)) {
    pending.delete(pairedHostId)
    if (!(await saveChanged(pairedHostId, batch).catch(() => false))) {
      // Not saved, so each server's next read tries again.
      batch.forEach((kept, exec) => {
        const at = keptSlot(pairedHostId, exec)
        void (saved.get(at) === kept && saved.delete(at))
      })
    }
  }
  flushing.delete(pairedHostId)
}

/** Saves a server's complete list in the background, only when it differs from what this page last saved. */
export function keepMentionBotListing(
  pairedHostId: string,
  exec: ExecutionHostId,
  installationId: string,
  bots: readonly KeptMentionBot[]
): void {
  const [at, generation] = [keptSlot(pairedHostId, exec), keptBotsGeneration(pairedHostId)]
  const record = recordOf(installationId, bots)
  const kept = { record, text: JSON.stringify(record), generation }
  if (saved.get(at)?.text === kept.text || !keptBotsUsable(pairedHostId, generation)) {
    return
  }
  saved.set(at, kept)
  pending.set(pairedHostId, (pending.get(pairedHostId) ?? new Map()).set(exec, kept))
  if (!flushing.has(pairedHostId)) {
    flushing.set(pairedHostId, flush(pairedHostId))
  }
}

/** The servers' saved lists, each only if it is from the installation asked for; null when unreadable. */
export async function readKeptMentionBotListings(
  pairedHostId: string,
  targets: readonly { exec: ExecutionHostId; installationId: string }[]
): Promise<Map<ExecutionHostId, readonly KeptMentionBot[]> | null> {
  const generation = keptBotsGeneration(pairedHostId)
  await flushing.get(pairedHostId)
  const store = await mentionDeviceStore(pairedHostId).catch(() => null)
  const keys = targets.map((t) => mentionListingStoreKey(t.exec))
  const read = await store?.read(pairedHostId, 'cache', keys).catch(() => null)
  if (read?.status !== 'ok' || !keptBotsUsable(pairedHostId, generation)) {
    return null
  }
  return new Map(
    targets.flatMap(({ exec, installationId }, i) => {
      const row = read.values[i]
      const parsed = recordSchema.safeParse(row ? decodeDeviceStoreValue(row) : null)
      return parsed.success && parsed.data.installationId === installationId
        ? [[exec, parsed.data.bots] as const]
        : []
    })
  )
}
