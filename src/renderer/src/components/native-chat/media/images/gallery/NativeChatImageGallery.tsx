import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getLocalImageCacheKey } from '@/components/editor/document-images/useLocalImageSrc'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatImageFileLinkContext,
  type NativeChatMarkdownImageOwner
} from '../native-chat-markdown-image-owner'
import {
  NATIVE_CHAT_GALLERY_ROOT_ATTRIBUTE,
  NativeChatGalleryCoveredFocusContext,
  NativeChatGalleryControllerContext,
  type NativeChatGalleryController,
  type NativeChatGalleryRecord
} from './native-chat-image-gallery-context'
import {
  captureNativeChatGallery,
  type NativeChatGalleryEntry
} from './native-chat-image-gallery-capture'
import { joinSentences } from '../../../../../../../shared/text/sentence-joining'
import { NativeChatImageGalleryDialog } from './NativeChatImageGalleryDialog'
import { useGalleryHistory, type GalleryPaging, type GalleryScan } from './use-gallery-history'
import { hasOtherImageCandidates } from './native-chat-gallery-history'
import type { NativeChatTranscriptSlot } from '../../../conversation/slots/native-chat-transcript-slots'
import { NativeChatVisualOwnerContext } from '../../visuals/native-chat-visual-owner'

export type { GalleryPaging }

const FENCE_ACCESS = chatImageAccess()

export type NativeChatGalleryCloseReason = 'user' | 'handoff' | 'hidden' | 'image' | 'chat'

export type GallerySession = {
  scan?: GalleryScan
  oldest?: string
  /** Remaining automatic pages after this one. Undefined stops an earlier-image search. */
  pages?: number
  entries: NativeChatGalleryEntry[]
  index: number
  announcement: string
  open: boolean
  opener: Element
  root: Element
  fence: string
  direction?: 'previous' | 'next'
  closedBy?: NativeChatGalleryCloseReason
}

/** Who may read the captured images: a new session, runtime or host must not keep showing them. */
function galleryFence(owner: NativeChatMarkdownImageOwner): string {
  return `${owner.sessionId ?? ''}\0${getLocalImageCacheKey('', null, owner.runtimeContext ?? undefined, FENCE_ACCESS)}`
}

function focusable(element: Element | null | undefined): HTMLElement | null {
  const target =
    element instanceof HTMLElement && element.tagName !== 'BUTTON'
      ? element.querySelector('button')
      : element
  return target instanceof HTMLElement && target.isConnected && !target.closest('[inert]')
    ? target
    : null
}

function stepAnnouncement(
  t: ReturnType<typeof useTranslate>,
  live: boolean[],
  index: number,
  title: string
): string {
  const position = live.slice(0, index + 1).filter(Boolean).length
  const count = live.filter(Boolean).length
  const step = t(
    'components.native-chat.imageGallery.stepAnnouncement',
    'Image {{position}} of {{count}} in this view: {{title}}.',
    { position, count, title }
  )
  const end =
    position === 1
      ? t('components.native-chat.imageGallery.firstImage', 'First image.')
      : position === count
        ? t('components.native-chat.imageGallery.lastImage', 'Last image.')
        : ''
  return joinSentences([step, end])
}

/** A subagent view over this list makes it inert without changing the tab's visibility. */
function shown(owner: NativeChatMarkdownImageOwner | null, root: Element | null): boolean {
  return owner?.isVisible !== false && root !== null && !root.closest('[inert]')
}

/** Browse settled images without mounting offscreen transcript rows. */
export function NativeChatImageGallery({
  loadedMessageIds,
  slots,
  loadEarlier,
  retainHistory,
  children
}: GalleryPaging & {
  slots?: readonly NativeChatTranscriptSlot[]
  loadedMessageIds: ReadonlySet<string>
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const coveredFocus = useContext(NativeChatGalleryCoveredFocusContext)
  const fence = owner ? galleryFence(owner) : null
  const [records] = useState(() => new WeakMap<Element, NativeChatGalleryRecord>())
  const [session, setSession] = useState<GallerySession | null>(null)
  const visuals = Boolean(useContext(NativeChatVisualOwnerContext))
  const history = { slots, loadedMessageIds, owner, visuals, loadEarlier, retainHistory }
  const { previousPage, busy } = useGalleryHistory(session, setSession, history)
  const latest = useRef({ fence, ...history })
  const notice = useRef<string | number | undefined>(undefined)

  useLayoutEffect(() => {
    latest.current = { fence, ...history }
  })

  const controller = useMemo<NativeChatGalleryController>(
    () => ({
      register: (element, record) => records.set(element, record),
      tryOpen: (element, block) => {
        const root = element.closest(`[${NATIVE_CHAT_GALLERY_ROOT_ATTRIBUTE}]`)
        const current = latest.current
        const { fence: currentFence, owner: currentOwner } = current
        if (!root || !shown(currentOwner, root) || !currentOwner || currentFence === null) {
          return false
        }
        const scan = current.slots
          ? {
              slots: current.slots,
              owner: currentOwner,
              visuals: current.visuals,
              loaded: current.loadedMessageIds
            }
          : undefined
        const capture = captureNativeChatGallery(root, records, element, block, () =>
          Boolean(
            current.loadEarlier ||
            (scan && hasOtherImageCandidates(scan.slots, records.get(element)?.messageId))
          )
        )
        if (!capture) {
          return false
        }
        toast.dismiss(notice.current)
        const active = document.activeElement
        setSession({
          ...capture,
          scan,
          announcement: '',
          open: true,
          opener: active && element.contains(active) ? active : element,
          root,
          fence: currentFence
        })
        return true
      }
    }),
    [records]
  )

  const close = (closedBy: NativeChatGalleryCloseReason): void => {
    setSession((current) => (current?.open ? { ...current, open: false, closedBy } : current))
    if (closedBy === 'image' || closedBy === 'chat') {
      notice.current = toast(
        closedBy === 'image'
          ? t(
              'components.native-chat.imageGallery.closedImageChanged',
              'Preview closed because an image changed. Open a thumbnail to capture the current set.'
            )
          : t(
              'components.native-chat.imageGallery.closedChatChanged',
              'Preview closed because the chat changed. Open a thumbnail to capture the current set.'
            )
      )
    }
  }

  const selected = session?.open ? session.entries[session.index] : undefined
  useLayoutEffect(() => {
    if (!selected || !session) {
      return
    }
    if (!shown(owner, session.root)) {
      close('hidden')
    } else if (fence !== session.fence) {
      close('chat')
    } else if (!loadedMessageIds.has(selected.messageId)) {
      close('image')
    }
  })

  // Liveness reads only the list's own message ids, never producer records, so it is current here.
  const entries = session?.entries
  const live = useMemo(
    () => entries?.map((entry) => loadedMessageIds.has(entry.messageId)) ?? [],
    [entries, loadedMessageIds]
  )
  const previous = session && session.index > 0 ? live.lastIndexOf(true, session.index - 1) : -1
  const next = session ? live.indexOf(true, session.index + 1) : -1

  const restoreFocus = (current: GallerySession): void => {
    if (current.closedBy === 'handoff') {
      return
    }
    if (current.closedBy === 'hidden') {
      // The view that covered the list opened while focus was in here, so it could not take it then.
      const active = document.activeElement
      if (!active || active === document.body) {
        coveredFocus?.()?.focus({ preventScroll: true })
      }
      return
    }
    if (useAppStore.getState().activeModal !== 'none') {
      return
    }
    const openerAt = current.entries.findIndex(({ trigger }) => trigger?.contains(current.opener))
    const nearest = current.entries
      .flatMap((entry, at) =>
        entry.trigger ? [{ entry, distance: Math.abs(at - Math.max(openerAt, 0)) }] : []
      )
      .sort((a, b) => a.distance - b.distance)
    const target =
      focusable(current.opener) ??
      nearest.map(({ entry }) => focusable(entry.trigger)).find(Boolean)
    const scroller = current.root.closest<HTMLElement>('[tabindex]')
    ;(target ?? (scroller && !scroller.closest('[inert]') ? scroller : null))?.focus({
      preventScroll: true
    })
  }

  return (
    <NativeChatGalleryControllerContext value={controller}>
      {children}
      {session ? (
        <NativeChatImageGalleryDialog
          open={session.open && session.fence === fence}
          busy={busy}
          entry={session.entries[session.index]}
          position={live.slice(0, session.index + 1).filter(Boolean).length}
          count={live.filter(Boolean).length}
          announcement={session.announcement}
          fileLinkContext={nativeChatImageFileLinkContext(owner)}
          onStep={(direction) => {
            const to = direction === 'previous' ? previous : next
            if (direction === 'previous' && to < 0) {
              previousPage?.()
            } else if (to >= 0) {
              setSession({
                ...session,
                pages: undefined,
                index: to,
                direction,
                announcement: stepAnnouncement(t, live, to, session.entries[to].image.title)
              })
            }
          }}
          onBlocked={() => {
            // A changed local file can fail validation after this gallery was captured.
            const preferPrevious = session.direction === 'previous'
            const to = preferPrevious && previous >= 0 ? previous : next >= 0 ? next : previous
            if (to < 0) {
              close('image')
              return
            }
            const remaining = session.entries.filter((_, at) => at !== session.index)
            const index = to > session.index ? to - 1 : to
            setSession({
              ...session,
              pages: undefined,
              entries: remaining,
              index,
              announcement: stepAnnouncement(
                t,
                live.filter((_, at) => at !== session.index),
                index,
                remaining[index].image.title
              )
            })
          }}
          canStep={{
            previous: !session.scan && (previous >= 0 || !!previousPage),
            next: next >= 0 && (!session.scan || session.scan.prepend === true)
          }}
          onClose={close}
          onCloseAutoFocus={(event) => {
            if (!event.defaultPrevented) {
              event.preventDefault()
              restoreFocus(session)
            }
            setSession(null)
          }}
        />
      ) : null}
    </NativeChatGalleryControllerContext>
  )
}
