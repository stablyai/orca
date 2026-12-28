import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { createKeyedUpdateListeners } from '../../host-screen/identity/updates/keyed-update-listeners'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import {
  BOT_AVATAR_POSES,
  type BotAvatarPose,
  type BotAvatarVariants,
  botAvatarVariantUrl,
  hasAvatarVariants
} from '../../../../src/shared/bot-avatar'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botAvatarRead, type ListedBot } from '../core/host-bots-operations'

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
type BotUpload = {
  uri: string | null
  /** Animations as data URLs, when its host has them. */
  poses: BotAvatarVariants
  asked: Set<string>
}
const uploads = new Map<string, BotUpload>()
// How many mounted avatars draw each bot: a drawn picture is never dropped.
const drawn = new Map<string, number>()
const listeners = createKeyedUpdateListeners()
let trimQueued = false
let readsInTurn: Promise<void> = Promise.resolve()

function uploadId(hostKey: string, botId: string): string {
  return `${hostKey}\0${botId}`
}

/** Whether a picture under `hostKey` is still to be read, once that host's bots are listed again. */
export function hasWaitingBotAvatar(hostKey: string): boolean {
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
    kept += drawn.has(id) ? 0 : heldChars(upload)
  }
  for (const [id, upload] of uploads) {
    if (kept <= UNDRAWN_PICTURES_BUDGET) {
      return
    }
    if (!drawn.has(id) && upload.uri) {
      // With its versions, so the next draw reads it again.
      kept -= heldChars(upload)
      uploads.delete(id)
    }
  }
}

function heldChars(upload: BotUpload): number {
  return [upload.uri, ...Object.values(upload.poses)].reduce<number>(
    (sum, uri) => sum + (uri?.length ?? 0),
    0
  )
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

function readUpload(id: string, botId: string, avatar: string): void {
  const upload = uploads.get(id) ?? { uri: null, poses: {}, asked: new Set() }
  if (upload.asked.has(avatar)) {
    return
  }
  const client = listedBy.get(id)
  if (!client) {
    waiting.set(id, avatar)
    return
  }
  upload.asked.add(avatar)
  uploads.set(id, upload)
  // One read at a time: a long list must not pull every multi-MB picture over the link at once.
  readsInTurn = readsInTurn
    .then(() =>
      botAvatarRead.request(client, {
        botId,
        // Asked only of a host that stored them; an older one never names such a version.
        ...(hasAvatarVariants(avatar) && { withVariants: true })
      })
    )
    .then((reply) => readHostMethodReply(reply, botAvatarRead.interpret))
    .catch(() => null)
    .then((read) => {
      if (read?.kind !== 'answered') {
        // Asked again once the host lists the bot again.
        upload.asked.delete(avatar)
        if (uploads.get(id) === upload) {
          waiting.set(id, avatar)
        }
        return
      }
      const { png, variants } = read.value
      upload.uri = png ? `data:image/png;base64,${png}` : null
      upload.poses = {}
      for (const pose of BOT_AVATAR_POSES) {
        const data = variants?.[pose]
        if (data) {
          upload.poses[pose] = botAvatarVariantUrl(data)
        }
      }
      // Only undrawn pictures count against the budget.
      if (!drawn.has(id)) {
        dropUndrawnPastBudgetSoon()
      }
      listeners.notify([id])
    })
}

/** The bot's uploaded picture from the host listed under `hostKey`, read once per upload when first drawn;
 *  null until then, when unreadable, or without `hostKey` (it could be another host's same-id bot).
 *  Animated when its host has an animation for `pose`. */
export function useBotAvatarUpload(
  botId: string | null,
  avatar: string | null,
  hostKey?: string | null,
  pose: BotAvatarPose | null = null
): string | null {
  const id = botId && avatar && hostKey ? uploadId(hostKey, botId) : null
  // Apart from the read, so a new upload version never lets go of the picture it replaces.
  useEffect(() => (id ? draw(id) : undefined), [id])
  useEffect(() => {
    if (id && botId && avatar) {
      readUpload(id, botId, avatar)
    }
  }, [id, botId, avatar])
  const subscribe = useCallback(
    (listener: () => void) => (id ? listeners.subscribeKey(id, listener) : () => {}),
    [id]
  )
  const read = () => {
    const upload = id ? uploads.get(id) : undefined
    return (pose && upload?.poses[pose]) ?? upload?.uri ?? null
  }
  return useSyncExternalStore(subscribe, read, read)
}
