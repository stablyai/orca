// Where a bot's picture loads from: a bundled mascot, or its uploaded PNG read once per version.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isBotHostAway } from '@/lib/bot-host-views'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import { botRefKey, type BotOnHost } from '@/lib/bot-hosts'
import { type BotAvatarVariants, parseBotAvatar } from '../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../shared/bot-types'
import { wornBotOutfit } from '../../../../../shared/bots/avatars/bot-avatar-outfit'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotGroupFacePicture, BotGroupFacePictures } from '../groups/bot-group-face-pictures'
import { useBotMascotLayers, type BotOutfitArt, type BotPictureSize } from './bot-mascot-look'
import { useBotPictureSrc } from './bot-avatar-motion'
import {
  botUploadRead,
  lacksVariants,
  type LoadedUpload,
  peekBotUpload,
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
  size: BotPictureSize = 'small',
  working = false
): {
  src: string | null
  outfit: BotOutfitArt | null
  held: boolean
  /** The still picture, when `src` may be an animation. */
  poster?: string | null
  variants?: BotAvatarVariants
} {
  const parsed = parseBotAvatar(bot.avatar)
  const mascot = useBotMascotLayers(
    parsed?.kind === 'mascot' ? parsed.id : null,
    bot.avatarColor,
    wornBotOutfit(bot.avatarOutfit),
    size
  )
  const upload = useUploadSrc(bot)
  // Variants stay with the poster they loaded with; the shared entry may move to another version.
  const variants = upload.variants ?? undefined
  const src = useBotPictureSrc(upload.src, variants, working)
  return mascot
    ? { ...mascot, held: false }
    : { src, poster: upload.src, variants, held: upload.held, outfit: null }
}

type ShownUpload = LoadedUpload & {
  botKey: string
  version: string
  /** Still shown while another version of this bot loads; asking for no upload, or that version's
   *  read failing, ends that. */
  holds: boolean
}

function useUploadSrc(bot: AvatarBot): LoadedUpload & { held: boolean } {
  const parsed = parseBotAvatar(bot.avatar)
  const { hostId, id } = bot
  const version = parsed?.kind === 'upload' ? parsed.version : null
  const key = botRefKey({ hostId, id })
  const cached = version ? peekBotUpload({ hostId, id }, version) : null
  const [upload, setUpload] = useState<ShownUpload | null>(() =>
    version && cached?.src
      ? { botKey: key, version, src: cached.src, variants: cached.variants, holds: true }
      : null
  )
  const own = version && upload?.botKey === key ? upload : null
  const exact = own?.version === version
  // A mascot or another bot in between ends the hold, so the next upload starts from its initial;
  // asking for the shown version again lets it hold for the next one.
  const holds = exact || Boolean(own?.holds)
  const alreadyShown = Boolean(exact && own?.src)
  const alreadyLoaded = Boolean(alreadyShown && version && own && !lacksVariants(version, own))
  if (
    !alreadyLoaded &&
    version &&
    cached?.src &&
    !(alreadyShown && lacksVariants(version, cached))
  ) {
    setUpload({ botKey: key, version, src: cached.src, variants: cached.variants, holds: true })
  } else if (upload && upload.holds !== holds) {
    setUpload({ ...upload, holds })
  }
  const generation = useUploadGeneration(hostId, Boolean(version) && !alreadyLoaded)
  const displayed = holds ? own : null
  useLayoutEffect(() => {
    if (!displayed?.src) {
      return
    }
    return retainBotUploadSrc({ hostId, id }, displayed.version, displayed.src, displayed.variants)
  }, [hostId, id, displayed])
  useEffect(() => {
    if (!version || alreadyLoaded) {
      return
    }
    const ref = { hostId, id }
    let live = true
    // A version names the bytes, so a picture shown for it stays: an empty or failed answer for the
    // same version never hides it, whatever the shared cache holds by then (another view may have put
    // an older version of this bot there). An empty answer replaces another version's held picture.
    const show = ({ src, variants }: LoadedUpload): void => {
      if (live) {
        setUpload((shown) =>
          src === null && (!shown || (shown.botKey === key && shown.version === version))
            ? shown
            : { botKey: key, version, src, variants, holds: true }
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
      const loaded = peekBotUpload(ref, version)
      if (loaded?.src) {
        show(loaded)
      }
      return Boolean(loaded?.src)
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
          show(read)
        }
      })
    }
    return () => {
      live = false
      stopLoads()
    }
  }, [hostId, id, key, version, generation, alreadyLoaded])
  const src = displayed?.src ?? null
  return { src, variants: displayed?.variants, held: src !== null && !exact }
}
