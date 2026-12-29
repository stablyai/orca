// Where a bot's picture loads from: a bundled mascot, or its uploaded PNG read once per version.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isBotHostAway } from '@/lib/bot-host-views'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import type { BotOnHost } from '@/lib/bot-hosts'
import type { AvatarUploadRef } from '@/lib/bot-avatar-rpc'
import { parseBotAvatar } from '../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../shared/bot-types'
import { wornBotOutfit } from '../../../../../shared/bots/avatars/bot-avatar-outfit'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotGroupFacePicture, BotGroupFacePictures } from '../groups/bot-group-face-pictures'
import { useBotMascotLayers, type BotOutfitArt, type BotPictureSize } from './bot-mascot-look'
import {
  avatarUploadKey,
  botUploadRead,
  peekBotUploadSrc,
  readBotUploadSrc,
  retainBotUploadSrc,
  subscribeToBotUploadLoads
} from './bot-avatar-upload-cache'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export { peekBotUploadSrc, readBotUploadSrc, subscribeToBotUploadLoads }

// Group rows subscribe directly to a panel picture instead of mounting useBotAvatarLook.
export function shareGroupAvatarUploads(pictures: BotGroupFacePictures): BotGroupFacePictures {
  const handles = new WeakMap<BotGroupFacePicture, BotGroupFacePicture>()
  return {
    ...pictures,
    faceOf: ({ hostId, id }, version) => {
      const bot = { hostId, id }
      const face = pictures.faceOf(bot, version)
      const existing = handles.get(face)
      if (existing) {
        return existing
      }
      const read = () => face.read() ?? peekBotUploadSrc(bot, version) ?? null
      const handle: BotGroupFacePicture = {
        read,
        folded: face.folded && { ...face.folded, read },
        subscribe: (notify) => {
          let release: (() => void) | undefined
          const retain = (): void => {
            const src = read()
            if (src && !release) {
              release = retainBotUploadSrc(bot, version, src)
            }
          }
          const stop = face.subscribe(() => {
            retain()
            notify()
          })
          retain()
          return () => {
            stop()
            release?.()
          }
        }
      }
      handles.set(face, handle)
      return handle
    }
  }
}

function subscribeToUploadHost(listener: () => void): () => void {
  const stopListing = subscribeToBotChanges(listener)
  const stopRetry = onBotHostCameBack(listener)
  return () => {
    stopListing()
    stopRetry()
  }
}

/** Only pending pictures follow the host. A reconnect retries a failed or empty read. */
function useUploadGeneration(hostId: ExecutionHostId, pending: boolean): number | null {
  const read = () => (pending && !isBotHostAway(hostId) ? botHostGeneration(hostId) : null)
  return useSyncExternalStore(pending ? subscribeToUploadHost : subscribeToNothing, read, read)
}

type AvatarBot = Pick<Bot, 'id' | 'avatar' | 'avatarColor' | 'avatarOutfit'> & BotOnHost

/** The picture with its outfit's art as a second image over it, for a tile that can stack the two.
 *  `held` marks an earlier upload's picture still shown while the requested version loads: fine to
 *  show, never this version's bytes. */
export function useBotAvatarLook(
  bot: AvatarBot,
  size: BotPictureSize = 'small'
): { src: string | null; outfit: BotOutfitArt | null; held: boolean } {
  const parsed = parseBotAvatar(bot.avatar)
  const mascot = useBotMascotLayers(
    parsed?.kind === 'mascot' ? parsed.id : null,
    bot.avatarColor,
    wornBotOutfit(bot.avatarOutfit),
    size
  )
  const upload = useUploadSrc(bot)
  return mascot ? { ...mascot, held: false } : { ...upload, outfit: null }
}

type ShownUpload = {
  botKey: string
  version: string
  src: string | null
  /** Still shown while another version of this bot loads; asking for no upload, or that version's
   *  read failing, ends that. */
  holds: boolean
}

export function useUploadSrc(bot: AvatarUploadRef & { avatar?: string | null }): {
  src: string | null
  held: boolean
} {
  const parsed = parseBotAvatar(bot.avatar ?? null)
  const { hostId, id, group } = bot
  const version = parsed?.kind === 'upload' ? parsed.version : null
  const key = avatarUploadKey(bot)
  const cached = version ? peekBotUploadSrc(bot, version) : null
  const [upload, setUpload] = useState<ShownUpload | null>(() =>
    version && cached ? { botKey: key, version, src: cached, holds: true } : null
  )
  const own = version && upload?.botKey === key ? upload : null
  const exact = own?.version === version
  // A mascot or another bot in between ends the hold, so the next upload starts from its initial;
  // asking for the shown version again lets it hold for the next one.
  const holds = exact || Boolean(own?.holds)
  const alreadyLoaded = Boolean(exact && own?.src)
  if (!alreadyLoaded && version && cached) {
    setUpload({ botKey: key, version, src: cached, holds: true })
  } else if (upload && upload.holds !== holds) {
    setUpload({ ...upload, holds })
  }
  const generation = useUploadGeneration(hostId, Boolean(version) && !alreadyLoaded)
  const displayed = holds ? own : null
  useLayoutEffect(() => {
    if (!displayed?.src) {
      return
    }
    return retainBotUploadSrc({ hostId, id, group }, displayed.version, displayed.src)
  }, [hostId, id, group, displayed])
  useEffect(() => {
    if (!version || alreadyLoaded) {
      return
    }
    const ref = { hostId, id, group }
    let live = true
    // A version names the bytes, so a picture shown for it stays: an empty or failed answer for the
    // same version never hides it, whatever the shared cache holds by then (another view may have put
    // an older version of this bot there). An empty answer replaces another version's held picture.
    const show = (src: string | null): void => {
      if (live) {
        setUpload((shown) =>
          src === null && (!shown || (shown.botKey === key && shown.version === version))
            ? shown
            : { botKey: key, version, src, holds: true }
        )
      }
    }
    // A failed read says nothing about this version: it only ends the hold, so asking for the held
    // version again still shows its picture at once.
    const release = (): void => {
      if (live) {
        setUpload((shown) =>
          shown && shown.version !== version ? { ...shown, holds: false } : shown
        )
      }
    }
    // A picture loaded for this version by any read (another view's, or one from before the host came
    // back that answered late) shows here too.
    const showLoaded = (): boolean => {
      const loaded = peekBotUploadSrc(ref, version)
      if (loaded) {
        show(loaded)
      }
      return Boolean(loaded)
    }
    const stopLoads = subscribeToBotUploadLoads((loadedKey) => {
      if (loadedKey === key) {
        showLoaded()
      }
    })
    // An away server can't answer, but a picture already loaded from it still shows.
    if (generation === null) {
      if (!showLoaded()) {
        release()
      }
    } else {
      void botUploadRead(ref, version, generation).then((read) => {
        if (read === 'failed') {
          release()
        } else if (read.src || !showLoaded()) {
          show(read.src)
        }
      })
    }
    return () => {
      live = false
      stopLoads()
    }
  }, [hostId, id, group, key, version, generation, alreadyLoaded])
  const src = displayed?.src ?? null
  return { src, held: src !== null && !exact }
}
