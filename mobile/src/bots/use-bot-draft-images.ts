// Photos on an item's comment or a group post, as the desktop's composers take them: each is shrunk,
// uploads to a chat on the host and gets an [Image #N] in the words, numbered as the thumbnails are.
// They stay with the draft for the app session, so a step or Back loses none, and an upload in flight lands.
import { useSyncExternalStore } from 'react'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../src/shared/agent-session/agent-session-attachments'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../../../src/shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '../../../src/shared/file-content/image-file-signature'
import { imageReferenceInsertion } from '../../../src/shared/native-chat/attachments/native-chat-image-reference'
import { queuedEditTextForKeptImages } from '../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { imageReferencesToPromptMarkers } from '../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { uploadMobileAgentSessionAttachment } from '../files/attachments/mobile-agent-session-attachment-upload'
import {
  fitMobileAgentImages,
  MobileImageCountError
} from '../files/attachments/mobile-agent-image-fit'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMediaPicker } from '../platform/media-picking/media-picker'
import {
  ImageLibraryPermissionError,
  type PickedMobileImage
} from '../platform/media-picking/media-picker-contract'
import type { PendingNativeChatImage } from '../session/native-chat/composer/attachments/mobile-native-chat-image-attachment'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { decodeBase64Bytes } from '../transport/encryption/base64-byte-codec'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** `path` is empty while it uploads. */
export type BotDraftImage = PendingNativeChatImage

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
  fitImages,
  uploadTile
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
  /** Injected so a test can drive the tiles a pick produces without the page's canvas. */
  fitImages?: typeof fitMobileAgentImages
  uploadTile?: typeof uploadMobileAgentSessionAttachment
}) {
  const fitPickedImages = fitImages ?? fitMobileAgentImages
  const sendTile = uploadTile ?? uploadMobileAgentSessionAttachment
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
    draft: MobileNativeChatDraftDestination,
    id: string,
    tile: PickedMobileImage
  ): Promise<void> => {
    const format = imageFormat(tile.base64)
    const { path } = await sendTile(target, {
      sessionId: session,
      name: `image.${format.extension}`,
      base64: tile.base64
    })
    // The fitted tile previews too, so the picked original's bytes aren't kept with the draft.
    const previewUri = tile.uri ?? `data:${format.mimeType};base64,${tile.base64}`
    change(draft, (current) =>
      current.map((image) => (image.id === id ? { ...image, path, previewUri } : image))
    )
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
    const spareSlots = (): number => AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - read(draftKey).length
    const tiles = await fitPickedImages(picked, spareSlots())
    // A single ordinary photo passes the fitter's check whatever the slots left, and another pick
    // can land while this one fits, so count again against the draft the chips are about to join.
    if (tiles.length > spareSlots()) {
      throw new MobileImageCountError()
    }
    const pickedIds = tiles.map(() => `draft-image-${(added += 1)}`)
    const chips = tiles.map((tile, index): BotDraftImage => ({
      id: pickedIds[index]!,
      path: '',
      previewUri: tile.uri ?? `data:image/png;base64,${tile.base64}`
    }))
    change(draft, (current) => [...current, ...chips])
    if (markersInText) {
      const all = ids()
      editText(
        (text) =>
          text + imageReferencesToPromptMarkers(imageReferenceInsertion(text, '', pickedIds), all)
      )
    }
    try {
      await Promise.all(
        tiles.map((tile, index) => upload(target, session, draft, pickedIds[index]!, tile))
      )
    } catch (error) {
      // One failed tile withdraws the whole pick, so a screenshot never arrives as a strip.
      drop(pickedIds, true)
      throw error
    }
  }

  const attach = async (): Promise<void> => {
    if (!client || !sessionId) {
      return
    }
    // A draft closed meanwhile (its group deleted) takes no late photo.
    const draft = mobileNativeChatDraftDestination(draftKey)
    pick(draftKey, 1)
    try {
      const photos: PickedMobileImage[] = []
      for await (const picked of picker.pickImages('library')) {
        photos.push(picked)
      }
      // Two picks from the same attach() each fit against the draft as it was, so fitting them one
      // after another is what keeps their chips together inside the limit.
      for (const picked of photos) {
        if (!draft.active) {
          return
        }
        try {
          await attachPicked(picked, draft, client, sessionId)
        } catch (error: unknown) {
          if (draft.active) {
            showToast(pickFailureMessage(error))
          }
        }
      }
    } catch (error) {
      showToast(
        error instanceof ImageLibraryPermissionError
          ? t('chat.useImageUpload.permissionDenied', 'Photo permission denied')
          : t('chat.useImageUpload.attachFailed', 'Attach failed')
      )
    } finally {
      pick(draftKey, -1)
    }
  }

  return {
    images,
    uploading: picks > 0 || images.some((image) => !image.path),
    attach,
    remove,
    /** Sending: these thumbnails go with the words, at once, so a page closed mid-send can't bring them
     *  back; any picked since stay, renumbered. */
    clearSent: (sent: readonly string[]) => drop(sent, false),
    /** A refused send's thumbnails come back after any picked since, as its words do. */
    returnRefused: (sent: readonly BotDraftImage[]) =>
      change(draftKey, (current) => [...current, ...sent])
  }
}
