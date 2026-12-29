import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { createKeyedUpdateListeners } from '../../host-screen/identity/updates/keyed-update-listeners'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botAvatarRead, groupAvatarRead, type ListedBot } from '../core/host-bots-operations'

const GROUP_PICTURE_RETRY_MS = 10_000
type Upload = { uri: string | null; asked: Set<string>; latestBotVersion?: string }
type GroupPicture = { groupId: string; avatar: string; retryAt?: number }

// Groups can be drawn even on a host with no bots. Mounted waits outlive a dropped client.
const groupClients = new Map<string, RpcClient>()
const waitingGroups = new Map<string, Map<string, GroupPicture>>()

// Pictures no screen draws, kept so a screen drawn again needn't read them over the link; least recently
// drawn go first past this many base64 characters (bytes, as Hermes stores them).
const UNDRAWN_PICTURES_BUDGET = 8 * 1024 * 1024

const listedIdsByKey = new Map<string, Set<string>>()

// Every map below is keyed by uploadId(hostKey, botId): two hosts may list the same bot id and upload
// version, and each must draw only its own picture.
// The client that last listed each bot, so a drawn upload reads from that bot's host.
const listedBy = new Map<string, RpcClient>()
// A drawn upload whose host has not listed it yet: read once it does.
const waiting = new Map<string, string>()
// Each bot's last picture and the upload versions already asked for; the host answers a bot's current
// picture whichever version asks, so an older version drawn in a room shows it too. Least recently drawn first.
const uploads = new Map<string, Upload>()
// How many mounted avatars draw each bot: a drawn picture is never dropped.
const drawn = new Map<string, number>()
const listeners = createKeyedUpdateListeners()
let trimQueued = false
let readsInTurn: Promise<void> = Promise.resolve()

function uploadId(hostKey: string, botId: string): string {
  return `${hostKey}\0${botId}`
}

function waitForGroup(key: string, id: string, picture: GroupPicture): void {
  const pending = waitingGroups.get(key) ?? new Map<string, GroupPicture>()
  pending.set(id, picture)
  waitingGroups.set(key, pending)
}

function clearGroupWait(key: string, id: string): void {
  const pending = waitingGroups.get(key)
  if (pending?.delete(id) && !pending.size) {
    waitingGroups.delete(key)
  }
}

function readyToRead(retryAt: number | undefined): boolean {
  return retryAt === undefined || Date.now() >= retryAt
}

/** Whether listing this host's bots now would let a queued picture be read. */
export function hasWaitingBotAvatar(hostKey: string): boolean {
  for (const picture of waitingGroups.get(hostKey)?.values() ?? []) {
    if (readyToRead(picture.retryAt)) {
      return true
    }
  }
  const prefix = uploadId(hostKey, '')
  for (const id of waiting.keys()) {
    if (id.startsWith(prefix)) {
      return true
    }
  }
  return false
}

/** Notes which host listed these bots under `key`, its whole list; nothing is read until a screen draws one. */
export function noteListedBots(
  client: RpcClient,
  key: string,
  bots: readonly Pick<ListedBot, 'id' | 'avatar'>[]
): void {
  const listed = new Set(bots.map((bot) => uploadId(key, bot.id)))
  for (const id of listedIdsByKey.get(key) ?? []) {
    // Gone from its host's list: nothing reads it there again. A wait stays, for a list that brings it back.
    if (!listed.has(id)) {
      listedBy.delete(id)
    }
  }
  if (listed.size) {
    listedIdsByKey.set(key, listed)
  } else {
    listedIdsByKey.delete(key)
  }
  for (const { id: botId, avatar } of bots) {
    const id = uploadId(key, botId)
    listedBy.set(id, client)
    if (avatar && waiting.get(id) === avatar) {
      waiting.delete(id)
      readUpload(id, botId, avatar)
    }
  }
  groupClients.set(key, client)
  for (const [id, { groupId, avatar }] of waitingGroups.get(key) ?? []) {
    readGroupUpload(id, groupId, avatar, key)
  }
}

/** Lets go of a removed paired host's clients, for its own bots and its servers'. Their pictures stay
 *  while drawn, as another paired host may relay the same server, and go under the budget after. */
export function forgetBotAvatarClients(pairedHostId: string): void {
  for (const [key, ids] of listedIdsByKey) {
    if (key === pairedHostId || key.startsWith(`${pairedHostId}\n`)) {
      for (const id of ids) {
        listedBy.delete(id)
      }
      listedIdsByKey.delete(key)
    }
  }
  for (const key of groupClients.keys()) {
    if (key === pairedHostId || key.startsWith(`${pairedHostId}\n`)) {
      groupClients.delete(key)
    }
  }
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
      // With its versions, so the next draw reads it again.
      kept -= upload.uri.length
      uploads.delete(id)
    }
  }
}

function draw(id: string, groupKey?: string | null): () => void {
  drawn.set(id, (drawn.get(id) ?? 0) + 1)
  return () => {
    const count = (drawn.get(id) ?? 1) - 1
    if (count > 0) {
      drawn.set(id, count)
      return
    }
    drawn.delete(id)
    if (groupKey) {
      clearGroupWait(groupKey, id)
    }
    const upload = uploads.get(id)
    if (upload) {
      // Now the most recently drawn.
      uploads.delete(id)
      uploads.set(id, upload)
    }
    dropUndrawnPastBudgetSoon()
  }
}

function readUpload(id: string, botId: string, avatar: string): void {
  if (uploads.get(id)?.asked.has(avatar)) {
    return
  }
  const client = listedBy.get(id)
  if (!client) {
    waiting.set(id, avatar)
    return
  }
  waiting.delete(id)
  queueRead(id, client, botId, avatar)
}

function readGroupUpload(id: string, groupId: string, avatar: string, key: string): void {
  const retryAt = waitingGroups.get(key)?.get(id)?.retryAt
  // A group's cache key already includes the version.
  if (uploads.has(id) || !readyToRead(retryAt)) {
    return
  }
  const client = groupClients.get(key)
  if (!client) {
    waitForGroup(key, id, { groupId, avatar, retryAt })
    return
  }
  clearGroupWait(key, id)
  queueRead(id, client, groupId, avatar, { key, retryAt })
}

function queueRead(
  id: string,
  client: RpcClient,
  botId: string,
  avatar: string,
  group?: { key: string; retryAt?: number }
): void {
  const upload: Upload = uploads.get(id) ?? { uri: null, asked: new Set() }
  if (!group) {
    upload.latestBotVersion = avatar
  }
  upload.asked.add(avatar)
  uploads.set(id, upload)
  // One read at a time: a long list must not pull every multi-MB picture over the link at once.
  readsInTurn = readsInTurn
    .then(async () =>
      group
        ? readHostMethodReply(
            await groupAvatarRead.request(client, { groupId: botId, avatar }),
            groupAvatarRead.interpret
          )
        : readHostMethodReply(
            await botAvatarRead.request(client, { botId }),
            botAvatarRead.interpret
          )
    )
    .catch(() => null)
    .then((read) => {
      if (read?.kind !== 'answered' || (group && !read.value.png)) {
        upload.asked.delete(avatar)
        if (uploads.get(id) !== upload) {
          return
        }
        if (!group) {
          // A newer version may already be queued or waiting for its host to reconnect.
          if (upload.latestBotVersion === avatar && !waiting.has(id)) {
            waiting.set(id, avatar)
          }
          return
        }
        uploads.delete(id)
        if (drawn.has(id)) {
          // Retry on the next listing. After a second miss, skip frequent listings for this version.
          const delay = group.retryAt === undefined ? 0 : GROUP_PICTURE_RETRY_MS
          waitForGroup(group.key, id, { groupId: botId, avatar, retryAt: Date.now() + delay })
        }
        return
      }
      upload.uri = read.value.png ? `data:image/png;base64,${read.value.png}` : null
      // Only undrawn pictures count against the budget.
      if (!drawn.has(id)) {
        dropUndrawnPastBudgetSoon()
      }
      listeners.notify([id])
    })
}

/** The bot's uploaded picture from the host listed under `hostKey`, read once per upload when first drawn;
 *  null until then, when unreadable, or without `hostKey` (it could be another host's same-id bot). */
export function useBotAvatarUpload(
  botId: string | null,
  avatar: string | null,
  hostKey?: string | null,
  group = false
): string | null {
  const id =
    botId && avatar && hostKey
      ? group
        ? `group:${uploadId(hostKey, botId)}\0${avatar}`
        : uploadId(hostKey, botId)
      : null
  // Apart from the read, so a new upload version never lets go of the picture it replaces.
  useEffect(() => (id ? draw(id, group ? hostKey : null) : undefined), [id, group, hostKey])
  useEffect(() => {
    if (id && botId && avatar && hostKey) {
      if (group) {
        readGroupUpload(id, botId, avatar, hostKey)
      } else {
        readUpload(id, botId, avatar)
      }
    }
  }, [id, botId, avatar, hostKey, group])
  const subscribe = useCallback(
    (listener: () => void) => (id ? listeners.subscribeKey(id, listener) : () => {}),
    [id]
  )
  const read = () => (id ? (uploads.get(id)?.uri ?? null) : null)
  return useSyncExternalStore(subscribe, read, read)
}
