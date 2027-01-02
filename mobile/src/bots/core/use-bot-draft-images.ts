// Photos on an item's comment or a group post, as the desktop's composers take them: each is shrunk,
// uploads to a chat on the host and gets an [Image #N] in the words, numbered as the thumbnails are.
// They stay with the draft for the app session, so a step or Back loses none, and an upload in flight lands.
import { useSyncExternalStore } from 'react'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '#shared/agent-session/agent-session-attachments'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '#shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { imageReferenceInsertion } from '#shared/native-chat/attachments/native-chat-image-reference'
import { queuedEditTextForKeptImages } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import { imageReferencesToPromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { uploadMobileAgentSessionAttachment } from '../../files/attachments/mobile-agent-session-attachment-upload'
import {
  fitMobileAgentImages,
  MobileImageCountError
} from '../../files/attachments/mobile-agent-image-fit'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import {
  ImageLibraryPermissionError,
  type PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import type { PendingNativeChatImage } from '../../session/native-chat/composer/attachments/mobile-native-chat-image-attachment'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { failToast } from '../../components/feedback/fail-toast'

/** `path` is empty while it uploads. */
type BotDraftImage = PendingNativeChatImage

// Picks still running per draft: the picker reads each photo before it shows, so Send waits for them.
const picking = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()
let added = 0

// The images live with the draft's text in chat's draft store, which saves a chat-scoped draft's uploaded ones.
function read(draftKey: string): readonly BotDraftImage[] {
  return readMobileNativeChatDraftInputs(draftKey).images
}

function change(
  draft: string | MobileNativeChatDraftDestination,
  next: (images: readonly BotDraftImage[]) => readonly BotDraftImage[]
): void {
  updateMobileNativeChatDraftInputs(draft, (held) => ({ ...held, images: next(held.images) }))
}

function pick(draftKey: string, by: 1 | -1): void {
  const count = (picking.get(draftKey) ?? 0) + by
  if (count > 0) {
    picking.set(draftKey, count)
  } else {
    picking.delete(draftKey)
  }
  listeners.get(draftKey)?.forEach((listener) => listener())
}

/** Photos still being read or fitted for a draft, before their chips exist. */
export function botDraftImagesPicking(draftKey: string): boolean {
  return (picking.get(draftKey) ?? 0) > 0
}

function subscribe(draftKey: string, listener: () => void): () => void {
  const set = listeners.get(draftKey) ?? new Set()
  set.add(listener)
  listeners.set(draftKey, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(draftKey)
    }
  }
}

/** Named and previewed by its bytes: the host takes only image names it reads as images. */
function imageFormat(base64: string): { extension: string; mimeType: string } {
  return (
    detectImageFileSignature(decodeBase64Bytes(base64.slice(0, 16))) ?? {
      extension: 'png',
      mimeType: 'image/png'
    }
  )
}

export function useBotDraftImages({
  client,
  draftKey,
  sessionId,
  editText,
  showToast,
  markersInText = true,
  admits
}: {
  client: RpcClient | null
  draftKey: string
  /** The chat that owns the uploads; null when the draft takes no images. */
  sessionId: string | null
  /** Changes the draft, even after its box closed. */
  editText: (change: (text: string) => string) => void
  showToast: (message: string) => void
  /** False keeps the words free of [Image #N], as a chat's composer does; the photos ride in order. */
  markersInText?: boolean
  admits?: () => boolean
}) {
  const t = useMobileTranslation()
  const picker = useMediaPicker()
  const images = useMobileNativeChatDraftInputs(draftKey, 'images')
  const picks = useSyncExternalStore(
    (listener) => subscribe(draftKey, listener),
    () => picking.get(draftKey) ?? 0
  )
  const ids = () => read(draftKey).map(({ id }) => id)

  const drop = (gone: readonly string[], inText: boolean): void => {
    const before = ids()
    change(draftKey, (current) => current.filter((image) => !gone.includes(image.id)))
    const after = ids()
    // Their [Image #N] go with them and the later ones count down; nothing to renumber when none are left of a send.
    if (markersInText && (inText || after.length > 0)) {
      editText((text) => queuedEditTextForKeptImages(text, before, after))
    }
  }
  const remove = (id: string): void => drop([id], true)

  const upload = async (
    target: RpcClient,
    session: string,
    tile: PickedMobileImage
  ): Promise<{ path: string; previewUri: string }> => {
    const format = imageFormat(tile.base64)
    const { path } = await uploadMobileAgentSessionAttachment(target, {
      sessionId: session,
      name: `image.${format.extension}`,
      base64: tile.base64
    })
    // The fitted tile previews too, so the picked original's bytes aren't kept with the draft.
    return { path, previewUri: tile.uri ?? `data:${format.mimeType};base64,${tile.base64}` }
  }

  /** The words for a pick that could not land: the reason a user can act on, else a plain refusal. */
  const pickFailureMessage = (error: unknown): string =>
    error instanceof MobileImageCountError
      ? t(
          'chat.useImageUpload.imageCountLimit',
          'Up to {{max}} images per message. Remove other images or split the screenshot.',
          { max: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT }
        )
      : error instanceof Error && error.message === CLIPBOARD_IMAGE_TOO_LARGE_ERROR
        ? t('chat.useImageUpload.imageTooLarge', 'Image too large to attach')
        : t('chat.useImageUpload.attachFailed', 'Attach failed')

  /** Lands one picked photo: its tiles become chips and upload together, or none of them do. */
  const attachPicked = async (
    picked: PickedMobileImage,
    draft: MobileNativeChatDraftDestination,
    target: RpcClient,
    session: string
  ): Promise<void> => {
    // A long screenshot becomes several readable tiles; they land together as one pick (#52258).
    const spareSlots = (): number =>
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - read(draft.scope).length
    const tiles = await fitMobileAgentImages(picked, spareSlots(), () => draft.active)
    if (!draft.active || tiles.length === 0) {
      return
    }
    // Another pick can land while this one fits, so count again against the draft the chips are about to join.
    if (tiles.length > spareSlots()) {
      throw new MobileImageCountError()
    }
    const pickedIds = tiles.map(() => `draft-image-${(added += 1)}`)
    const chips = tiles.map((tile, index): BotDraftImage => {
      const format = imageFormat(tile.base64)
      return {
        id: pickedIds[index]!,
        path: '',
        previewUri: tile.uri ?? `data:${format.mimeType};base64,${tile.base64}`
      }
    })
    change(draft, (current) => [...current, ...chips])
    if (markersInText) {
      const all = ids()
      editText(
        (text) =>
          text + imageReferencesToPromptMarkers(imageReferenceInsertion(text, '', pickedIds), all)
      )
    }
    const remainingIds = (): Set<string> => new Set(read(draft.scope).map(({ id }) => id))
    const anyStillAttached = (): boolean => {
      const current = remainingIds()
      return pickedIds.some((id) => current.has(id))
    }
    const uploaded = new Map<string, { path: string; previewUri: string }>()
    try {
      // Upload tiles sequentially so a 9-20 tile screenshot stays under the host's 8-upload concurrency cap.
      for (let index = 0; index < tiles.length; index += 1) {
        if (!draft.active) {
          return
        }
        const current = remainingIds()
        if (!pickedIds.some((id) => current.has(id))) {
          return
        }
        const tileId = pickedIds[index]!
        if (!current.has(tileId)) {
          continue
        }
        uploaded.set(tileId, await upload(target, session, tiles[index]!))
      }
      // Apply every tile's uploaded path in one draft update instead of persisting per tile.
      if (draft.active && uploaded.size > 0) {
        change(draft, (current) =>
          current.map((image) => {
            const done = uploaded.get(image.id)
            return done ? { ...image, ...done } : image
          })
        )
      }
    } catch (error) {
      if (!draft.active || !anyStillAttached()) {
        return
      }
      // One failed tile withdraws the whole pick, so a screenshot never arrives as a strip.
      drop(pickedIds, true)
      throw error
    }
  }

  const attach = async (
    pickPhotos = (): AsyncIterable<PickedMobileImage> => picker.pickImages('library')
  ): Promise<void> => {
    if (!client || !sessionId) {
      return
    }
    // A draft closed meanwhile (its group deleted) takes no late photo.
    const draft = mobileNativeChatDraftDestination(draftKey)
    if (read(draft.scope).length >= AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT) {
      failToast(showToast, pickFailureMessage(new MobileImageCountError()))
      return
    }
    pick(draftKey, 1)
    try {
      // Stream one picked photo at a time so multi-select doesn't hold every raw base64 in memory at once.
      for await (const picked of pickPhotos()) {
        if (!draft.active || admits?.() === false) {
          return
        }
        try {
          await attachPicked(picked, draft, client, sessionId)
          // Stop before reading the next staged photo if this pick filled the draft's last slot.
          if (picked.hasMore && read(draft.scope).length >= AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT) {
            if (draft.active) {
              failToast(showToast, pickFailureMessage(new MobileImageCountError()))
            }
            break
          }
        } catch (error: unknown) {
          if (draft.active) {
            failToast(showToast, pickFailureMessage(error))
          }
          // Stop reading remaining staged photos once the draft has no free slots left.
          if (
            error instanceof MobileImageCountError &&
            read(draft.scope).length >= AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
          ) {
            break
          }
        }
        if (admits?.() === false) {
          return
        }
      }
    } catch (error) {
      if (draft.active) {
        failToast(
          showToast,
          error instanceof ImageLibraryPermissionError
            ? t('chat.useImageUpload.permissionDenied', 'Photo permission denied')
            : t('chat.useImageUpload.attachFailed', 'Attach failed')
        )
      }
    } finally {
      pick(draftKey, -1)
    }
  }

  const { takePhoto } = picker
  /** Counts as a pick only once there is a photo, so a camera that never answers can't hold Send. */
  const attachFromCamera = async (take: NonNullable<typeof takePhoto>): Promise<void> => {
    const draft = mobileNativeChatDraftDestination(draftKey)
    const photo = await take()
    if (photo && draft.active) {
      await attach(() => photo)
    }
  }

  return {
    images,
    uploading: picks > 0 || images.some((image) => !image.path),
    attach: () => attach(),
    takePhoto: takePhoto && (() => attachFromCamera(takePhoto)),
    remove,
    /** Sending: these thumbnails go with the words, at once, so a page closed mid-send can't bring them
     *  back; any picked since stay, renumbered. */
    clearSent: (sent: readonly string[]) => drop(sent, false),
    /** A refused send's thumbnails come back after any picked since, as its words do. */
    returnRefused: (sent: readonly BotDraftImage[]) =>
      change(draftKey, (current) => [...current, ...sent])
  }
}
