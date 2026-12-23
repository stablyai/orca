import { useEffect, useSyncExternalStore } from 'react'
import { readHostMethodReply } from '../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botAvatarRead, type ListedBot } from './host-bots-operations'
import { pairedHostIdOfBotsKey } from './host-bots-key'
import {
  botAvatarHostAcceptRevision,
  botAvatarHostGeneration,
  forgetBotAvatarHostFence,
  isBotAvatarHostRevoked,
  isBotAvatarHostUsable,
  onBotAvatarHostFence,
  persistBotAvatarToDeviceStore,
  readStoredBotAvatar
} from './bot-avatar-upload-device-cache'

// Pictures no screen draws, kept so a screen drawn again needn't read them over the link; least recently
// drawn go first past this many base64 characters (bytes, as Hermes stores them).
const UNDRAWN_PICTURES_BUDGET = 8 * 1024 * 1024

// Every map below is keyed by uploadId(hostKey, botId): two hosts may list the same bot id and upload
// version, and each must draw only its own picture.
// The client and listing key that last listed each bot, so a drawn upload reads from that bot's host.
const listedBy = new Map<string, { client: RpcClient; key: string }>()
// Drawn upload versions whose host has not listed them yet: read once it does.
const waiting = new Map<string, Set<string>>()
// Each bot's last picture and the upload versions already asked for; the host answers a bot's current
// picture whichever version asks, so an older version drawn in a room shows it too. Least recently drawn first.
const uploads = new Map<string, { uri: string | null; asked: Set<string>; answered: boolean }>()
// How many mounted avatars draw each bot: a drawn picture is never dropped.
const drawn = new Map<string, number>()
// Per-upload disk hydration state (cleared on unpair, revocation, or memory drop).
const hydrating = new Map<
  string,
  { wanted: Set<string>; generation: number; supersededByRpc: boolean }
>()
const hydrated = new Set<string>()
const listeners = new Set<() => void>()
let trimQueued = false
let readsInTurn: Promise<void> = Promise.resolve()

const uploadId = (hostKey: string, botId: string): string => `${hostKey}\0${botId}`
const idOwnedBy = (id: string, pairedHostId: string): boolean =>
  id.startsWith(`${pairedHostId}\0`) || id.startsWith(`${pairedHostId}\n`)
const subscribeToNothing = (): (() => void) => () => {}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function waitForAvatar(id: string, avatar: string): void {
  const versions = waiting.get(id) ?? new Set<string>()
  versions.add(avatar)
  waiting.set(id, versions)
}

function clearWaitingAvatar(id: string, avatar: string): void {
  const versions = waiting.get(id)
  versions?.delete(avatar)
  if (versions?.size === 0) {
    waiting.delete(id)
  }
}

onBotAvatarHostFence((pairedHostId, reason) => {
  if (reason === 'forget') {
    for (const [id, { key }] of listedBy) {
      if (key === pairedHostId || key.startsWith(`${pairedHostId}\n`)) {
        listedBy.delete(id)
      }
    }
  }
  for (const collection of [waiting, hydrating, hydrated] as const) {
    for (const id of collection.keys()) {
      if (idOwnedBy(id, pairedHostId)) {
        collection.delete(id)
      }
    }
  }
  let droppedUpload = false
  for (const id of uploads.keys()) {
    if (idOwnedBy(id, pairedHostId)) {
      uploads.delete(id)
      droppedUpload = true
    }
  }
  if (droppedUpload || reason === 'accept') {
    listeners.forEach((listener) => listener())
  }
})

/** Notes which host listed these bots under `key`, its whole list; nothing is read until a screen draws one. */
export function noteListedBots(
  client: RpcClient,
  key: string,
  bots: readonly Pick<ListedBot, 'id' | 'avatar'>[]
): void {
  const listed = new Set(bots.map((bot) => uploadId(key, bot.id)))
  for (const [id, by] of listedBy) {
    // Gone from its host's list: nothing reads it there again. A wait stays, for a list that brings it back.
    if (by.key === key && !listed.has(id)) {
      listedBy.delete(id)
    }
  }
  for (const { id: botId, avatar } of bots) {
    const id = uploadId(key, botId)
    listedBy.set(id, { client, key })
    if (avatar && waiting.get(id)?.has(avatar)) {
      clearWaitingAvatar(id, avatar)
      readUploadFromHost(id, key, botId, avatar)
    }
  }
}

/** Lets go of a removed paired host's clients, cached pictures, and in-flight reads/writes before its store wipe. */
export function forgetBotAvatarClients(pairedHostId: string): void {
  forgetBotAvatarHostFence(pairedHostId)
}

// After the commit: a remount runs every cleanup before any mount, and must not drop what it draws again.
function dropUndrawnPastBudgetSoon(): void {
  if (!trimQueued) {
    trimQueued = true
    queueMicrotask(dropUndrawnPastBudget)
  }
}

function dropUndrawnPastBudget(): void {
  trimQueued = false
  let kept = 0
  for (const [id, upload] of uploads) {
    kept += drawn.has(id) ? 0 : (upload.uri?.length ?? 0)
  }
  for (const [id, upload] of uploads) {
    if (kept <= UNDRAWN_PICTURES_BUDGET) {
      return
    }
    if (!drawn.has(id) && upload.uri) {
      // With its versions and hydration mark, so the next draw restores from disk or reads again.
      kept -= upload.uri.length
      uploads.delete(id)
      hydrated.delete(id)
    }
  }
}

function draw(id: string): () => void {
  drawn.set(id, (drawn.get(id) ?? 0) + 1)
  return () => {
    const count = (drawn.get(id) ?? 1) - 1
    if (count > 0) {
      drawn.set(id, count)
      return
    }
    drawn.delete(id)
    const upload = uploads.get(id)
    if (upload) {
      // Now the most recently drawn.
      uploads.delete(id)
      uploads.set(id, upload)
    }
    dropUndrawnPastBudgetSoon()
  }
}

function readUploadFromHost(id: string, hostKey: string, botId: string, avatar: string): void {
  const pairedHostId = pairedHostIdOfBotsKey(hostKey) || undefined
  if (pairedHostId && isBotAvatarHostRevoked(pairedHostId)) {
    return
  }
  const upload = uploads.get(id) ?? { uri: null, asked: new Set<string>(), answered: false }
  if (upload.asked.has(avatar)) {
    return
  }
  const client = listedBy.get(id)?.client
  if (!client) {
    waitForAvatar(id, avatar)
    return
  }
  const generation = pairedHostId ? botAvatarHostGeneration(pairedHostId) : 0
  upload.asked.add(avatar)
  uploads.set(id, upload)
  // One read at a time: a long list must not pull every multi-MB picture over the link at once.
  readsInTurn = readsInTurn
    .then(() =>
      pairedHostId && !isBotAvatarHostUsable(pairedHostId, generation)
        ? null
        : botAvatarRead.request(client, { botId })
    )
    .then((reply) => (reply ? readHostMethodReply(reply, botAvatarRead.interpret) : null))
    .catch(() => null)
    .then((read) => {
      if (pairedHostId && !isBotAvatarHostUsable(pairedHostId, generation)) {
        return
      }
      if (read?.kind !== 'answered') {
        // Asked again once the host lists the bot again.
        upload.asked.delete(avatar)
        if (uploads.get(id) === upload) {
          waitForAvatar(id, avatar)
        }
        return
      }
      const { png, avatar: servedAvatar } = read.value
      // Budget eviction can detach `upload` while this RPC is in flight; apply onto the active map record.
      const target = uploads.get(id) ?? upload
      target.uri = png ? `data:image/png;base64,${png}` : null
      target.answered = true
      target.asked.add(avatar)
      if (servedAvatar) {
        target.asked.add(servedAvatar)
      }
      if (!uploads.has(id)) {
        uploads.set(id, target)
      }
      // Any in-flight disk read started before this RPC reply is now stale; detach so remounts read fresh.
      const pendingHydrate = hydrating.get(id)
      if (pendingHydrate) {
        pendingHydrate.supersededByRpc = true
        hydrating.delete(id)
      }
      if (pairedHostId) {
        persistBotAvatarToDeviceStore(
          id,
          pairedHostId,
          hostKey,
          botId,
          png,
          servedAvatar,
          generation
        )
      }
      // Its avatar may have gone while it was read.
      dropUndrawnPastBudgetSoon()
      listeners.forEach((listener) => listener())
    })
}

function hydrateFromDisk(
  id: string,
  hostKey: string,
  pairedHostId: string,
  botId: string,
  avatar: string
): void {
  const generation = botAvatarHostGeneration(pairedHostId)
  const inFlight = { wanted: new Set([avatar]), generation, supersededByRpc: false }
  hydrating.set(id, inFlight)
  void readStoredBotAvatar(id, pairedHostId, hostKey, botId, generation).then((cached) => {
    if (inFlight.supersededByRpc) {
      if (
        isBotAvatarHostUsable(pairedHostId, generation) &&
        !uploads.get(id)?.answered &&
        !hydrating.has(id) &&
        drawn.has(id)
      ) {
        for (const wantedAvatar of inFlight.wanted) {
          readUploadFromHost(id, hostKey, botId, wantedAvatar)
        }
      }
      return
    }
    if (hydrating.get(id) !== inFlight) {
      return
    }
    hydrating.delete(id)
    if (!isBotAvatarHostUsable(pairedHostId, generation)) {
      return
    }
    hydrated.add(id)
    const matched =
      cached.kind === 'hit' && inFlight.wanted.has(cached.avatar) ? cached.avatar : null
    if (matched && cached.kind === 'hit') {
      const upload = uploads.get(id) ?? { uri: null, asked: new Set<string>(), answered: false }
      if (!upload.answered) {
        upload.uri = `data:image/png;base64,${cached.png}`
        uploads.delete(id)
        uploads.set(id, upload)
        dropUndrawnPastBudgetSoon()
        listeners.forEach((listener) => listener())
      }
      upload.asked.add(matched)
      clearWaitingAvatar(id, matched)
    }
    for (const wantedAvatar of inFlight.wanted) {
      if (wantedAvatar !== matched) {
        readUploadFromHost(id, hostKey, botId, wantedAvatar)
      }
    }
  })
}

function ensureUpload(id: string, hostKey: string, botId: string, avatar: string): void {
  const pairedHostId = pairedHostIdOfBotsKey(hostKey) || undefined
  if (
    (pairedHostId && isBotAvatarHostRevoked(pairedHostId)) ||
    uploads.get(id)?.asked.has(avatar)
  ) {
    return
  }
  const inFlight = hydrating.get(id)
  if (inFlight) {
    inFlight.wanted.add(avatar)
    return
  }
  if (pairedHostId && !hydrated.has(id)) {
    hydrateFromDisk(id, hostKey, pairedHostId, botId, avatar)
    return
  }
  readUploadFromHost(id, hostKey, botId, avatar)
}

/** The bot's uploaded picture from the host listed under `hostKey`, hydrated from the encrypted device store
 *  when present or read once per upload when first drawn; null until then, when unreadable, or without `hostKey`. */
export function useBotAvatarUpload(
  botId: string | null,
  avatar: string | null,
  hostKey?: string | null
): string | null {
  const id = botId && avatar && hostKey ? uploadId(hostKey, botId) : null
  const pairedHostId = hostKey ? pairedHostIdOfBotsKey(hostKey) || undefined : undefined
  const acceptRevision = useSyncExternalStore(
    pairedHostId ? subscribe : subscribeToNothing,
    () => (pairedHostId ? botAvatarHostAcceptRevision(pairedHostId) : 0),
    () => 0
  )
  // Apart from the read, so a new upload version never lets go of the picture it replaces.
  useEffect(() => (id ? draw(id) : undefined), [id])
  useEffect(() => {
    if (id && hostKey && botId && avatar) {
      ensureUpload(id, hostKey, botId, avatar)
    }
  }, [id, hostKey, botId, avatar, acceptRevision])
  const read = () => (id ? (uploads.get(id)?.uri ?? null) : null)
  return useSyncExternalStore(id ? subscribe : subscribeToNothing, read, read)
}
