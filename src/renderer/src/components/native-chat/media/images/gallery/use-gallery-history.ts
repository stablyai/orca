import { useEffect, useEffectEvent, type Dispatch, type SetStateAction } from 'react'
import { NATIVE_CHAT_MAX_FILL_PAGES } from '../../../viewport/history/use-native-chat-older-history-autoload'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatLiveSession } from '../../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatTranscriptSlot } from '../../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatMarkdownImageOwner } from '../native-chat-markdown-image-owner'
import { collectGalleryHistory, type GalleryHistory } from './native-chat-gallery-history'
import type { GallerySession } from './NativeChatImageGallery'

export type GalleryPaging = Partial<Pick<NativeChatLiveSession, 'loadEarlier' | 'retainHistory'>>
export type GalleryScan = GalleryHistory & { prepend?: boolean }

export function useGalleryHistory(
  session: GallerySession | null,
  setSession: Dispatch<SetStateAction<GallerySession | null>>,
  {
    slots,
    loadedMessageIds,
    owner,
    visuals,
    loadEarlier,
    retainHistory
  }: GalleryPaging & {
    slots?: readonly NativeChatTranscriptSlot[]
    loadedMessageIds: ReadonlySet<string>
    owner: NativeChatMarkdownImageOwner | null
    visuals: boolean
  }
) {
  const t = useTranslate()
  const open = session?.open
  const scan = open ? session.scan : undefined
  const pages = open ? session.pages : undefined
  const searching = pages !== undefined
  const oldest = session?.oldest
  // A history page can consist entirely of folded rows. Track the source cursor separately.
  const first = open ? loadedMessageIds.values().next().value : undefined
  const canPrepend = Boolean(oldest && first && first !== oldest)

  useEffect(() => {
    if (open && retainHistory) {
      const release = retainHistory()
      return () => release()
    }
    return undefined
  }, [open, retainHistory])

  const mounted = useEffectEvent(() => session?.entries ?? [])
  useEffect(() => {
    if (!scan) {
      return
    }
    const controller = new AbortController()
    const captured = scan.prepend ? [] : mounted()
    const firstId = scan.loaded.values().next().value
    void collectGalleryHistory(scan, captured, controller.signal).then((images) => {
      if (controller.signal.aborted) {
        return
      }
      setSession((current) => {
        if (!current?.open || current.scan !== scan) {
          return current
        }
        const selected = current.entries[current.index]
        const retained = new Set(current.entries)
        const entries = scan.prepend
          ? [...images, ...current.entries]
          : images.filter((entry) => !entry.trigger || retained.has(entry))
        const at = entries.indexOf(selected)
        if (at === -1) {
          return { ...current, scan: undefined, pages: undefined }
        }
        const step = scan.prepend && current.pages !== undefined ? images.at(-1) : undefined
        return {
          ...current,
          entries,
          index: step ? images.length - 1 : at,
          oldest: firstId ?? current.oldest,
          scan: undefined,
          pages: step || !current.pages ? undefined : current.pages - 1,
          direction: step ? 'previous' : current.direction,
          announcement: step?.image.title ?? current.announcement
        }
      })
    })
    return () => controller.abort()
  }, [scan, setSession])

  const page = useEffectEvent(async () => {
    if (canPrepend && slots && owner && session) {
      const anchor = session.entries.find((entry) => loadedMessageIds.has(entry.messageId))
      const boundary = slots.findIndex(
        (slot) => slot.kind === 'message' && slot.message.id === anchor?.messageId
      )
      if (boundary === -1) {
        return 'superseded'
      }
      const earlier: GalleryScan = {
        slots: slots.slice(0, boundary),
        loaded: loadedMessageIds,
        owner,
        visuals,
        prepend: true
      }
      setSession((current) =>
        current?.open && current.pages !== undefined ? { ...current, scan: earlier } : current
      )
      return 'applied'
    }
    if (!loadEarlier || !slots || !owner) {
      return 'exhausted'
    }
    try {
      return await loadEarlier()
    } catch {
      return 'failed'
    }
  })
  const failed = useEffectEvent(() =>
    toast.error(t('components.native-chat.loadEarlierFailed', "Couldn't load earlier messages."))
  )
  useEffect(() => {
    if (!searching || scan) {
      return
    }
    let active = true
    void page().then((result) => {
      if (!active || result === 'applied') {
        return
      }
      if (result === 'failed' || result === 'unchanged') {
        failed()
      }
      setSession((current) => (current ? { ...current, pages: undefined } : current))
    })
    return () => {
      active = false
    }
  }, [searching, scan, canPrepend, oldest, setSession])

  const busy = Boolean(scan || searching)
  const previousPage =
    !busy && oldest && (canPrepend || loadEarlier)
      ? () =>
          setSession((current) =>
            current ? { ...current, pages: NATIVE_CHAT_MAX_FILL_PAGES - 1 } : current
          )
      : undefined
  return { previousPage, busy }
}
