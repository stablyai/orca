import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { createKeyedUpdateListeners } from '../../host-screen/identity/updates/keyed-update-listeners'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botAvatarRead, groupAvatarRead, type ListedBot } from '../core/host-bots-operations'

// Pictures no screen draws, kept so a screen drawn again needn't read them over the link; least recently
// drawn go first past this many base64 characters (bytes, as Hermes stores them).
const UNDRAWN_PICTURES_BUDGET = 8 * 1024 * 1024
const GROUP_PICTURE_RETRY_MS = 10_000

type Picture = { hostKey: string; botId: string; avatar: string; group: boolean }

// Group pictures use the same host connection as the bots but are read by group id and exact version.
const listedBy = new Map<string, { client: RpcClient; bots: Map<string, string | null> }>()
const waiting = new Map<string, Picture & { retryAt?: number }>()
// Each bot's last picture and the upload versions already asked for; the host answers a bot's current
// picture whichever version asks, so an older version drawn in a room shows it too. Least recently drawn first.
const uploads = new Map<string, { uri: string | null; asked: Set<string> }>()
// How many mounted avatars draw each bot: a drawn picture is never dropped.
const drawn = new Map<string, number>()
const listeners = createKeyedUpdateListeners()
let trimQueued = false
let readsInTurn: Promise<void> = Promise.resolve()

function uploadId(hostKey: string, botId: string): string {
  return `${hostKey}\0${botId}`
}

function readyToRead(retryAt: number | undefined): boolean {
  return retryAt === undefined || Date.now() >= retryAt
}

/** Whether listing this host's bots now would let a queued picture be read. */
export function hasWaitingBotAvatar(hostKey: string): boolean {
  for (const picture of waiting.values()) {
    if (picture.hostKey === hostKey && readyToRead(picture.retryAt)) {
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
  const listed = new Map(bots.map((bot) => [bot.id, bot.avatar]))
  listedBy.set(key, { client, bots: listed })
  for (const [id, picture] of waiting) {
    if (
      picture.hostKey === key &&
      (picture.group || listed.get(picture.botId) === picture.avatar)
    ) {
      readUpload(id, picture)
    }
  }
}

/** Lets go of a removed paired host's clients, for its own bots and its servers'. Their pictures stay
 *  while drawn, as another paired host may relay the same server, and go under the budget after. */
export function forgetBotAvatarClients(pairedHostId: string): void {
  for (const key of listedBy.keys()) {
    if (key === pairedHostId || key.startsWith(`${pairedHostId}\n`)) {
      listedBy.delete(key)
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

function draw(id: string): () => void {
  drawn.set(id, (drawn.get(id) ?? 0) + 1)
  return () => {
    const count = (drawn.get(id) ?? 1) - 1
    if (count > 0) {
      drawn.set(id, count)
      return
    }
    drawn.delete(id)
    if (waiting.get(id)?.group) {
      waiting.delete(id)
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

function readUpload(id: string, picture: Picture): void {
  const { botId, hostKey, avatar, group } = picture
  const retryAt = waiting.get(id)?.retryAt
  if (!readyToRead(retryAt)) {
    return
  }
  const upload = uploads.get(id) ?? { uri: null, asked: new Set<string>() }
  if (upload.asked.has(avatar)) {
    return
  }
  const listing = listedBy.get(hostKey)
  const client = group || listing?.bots.has(botId) ? listing?.client : null
  if (!client) {
    waiting.set(id, picture)
    return
  }
  waiting.delete(id)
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
        if (uploads.get(id) === upload && (!group || drawn.has(id))) {
          // Retry on the next listing. After a second miss, skip frequent listings for this version.
          const delay = retryAt === undefined ? 0 : GROUP_PICTURE_RETRY_MS
          waiting.set(id, group ? { ...picture, retryAt: Date.now() + delay } : picture)
        }
        if (group) {
          uploads.delete(id)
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
  useEffect(() => (id ? draw(id) : undefined), [id])
  useEffect(() => {
    if (id && botId && avatar && hostKey) {
      readUpload(id, { hostKey, botId, avatar, group })
    }
  }, [id, botId, avatar, hostKey, group])
  const subscribe = useCallback(
    (listener: () => void) => (id ? listeners.subscribeKey(id, listener) : () => {}),
    [id]
  )
  const read = () => (id ? (uploads.get(id)?.uri ?? null) : null)
  return useSyncExternalStore(subscribe, read, read)
}
