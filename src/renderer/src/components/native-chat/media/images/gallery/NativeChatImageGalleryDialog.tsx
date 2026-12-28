import { useId, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipTrigger } from '@/components/ui/tooltip'
import { ImagePreviewTooltipContent } from '@/components/editor/document-images/ImagePreviewTooltipContent'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import {
  acquireLocalImageSrcLease,
  useLocalImageSrcResult
} from '@/components/editor/document-images/useLocalImageSrc'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesInput } from '../../../../../../../shared/keybindings/matching-input'
import type { PanZoomSize } from '../../../../../../../shared/document-preview/pan-zoom-view'
import { NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS } from '../../notes/native-chat-notes-reasons'
import type { NativeChatFileLinkContext } from '../../../links/actions/native-chat-file-link-context'
import { copyableNativeChatImageSrc, keepPreviewOpenForChatMenu } from '../native-chat-image-copy'
import { useNativeChatImageOriginal } from '../native-chat-image-original'
import { NativeChatImageActionsMenu } from '../NativeChatImageActionsMenu'
import { NativeChatImageDownloadButton } from '../NativeChatImageDownloadButton'
import type { NativeChatGalleryEntry } from './native-chat-image-gallery-capture'
import type { NativeChatGalleryCloseReason } from './NativeChatImageGallery'

type StepDirection = 'previous' | 'next'

/** Moves focus a step or load took away: to an arrow after a step, otherwise the dialog itself. */
function recoverFocus(content: HTMLElement, direction: StepDirection | null): void {
  const active = document.activeElement
  const lost =
    !active ||
    active === document.body ||
    !active.isConnected ||
    (active instanceof HTMLButtonElement && active.disabled)
  if (!lost) {
    return
  }
  const arrow = (which: StepDirection): HTMLElement | null =>
    content.querySelector<HTMLElement>(`[data-image-step="${which}"]:not(:disabled)`)
  const target = direction
    ? (arrow(direction) ?? arrow(direction === 'next' ? 'previous' : 'next'))
    : null
  ;(target ?? content).focus({ preventScroll: true })
}

export function NativeChatImageGalleryDialog({
  open,
  entry,
  position,
  count,
  announcement,
  fileLinkContext,
  canStep,
  onStep,
  onBlocked,
  onClose,
  onCloseAutoFocus
}: {
  open: boolean
  entry: NativeChatGalleryEntry
  /** Among images whose messages are still loaded. */
  position: number
  count: number
  /** Said once per step; a count that later shrinks is not announced again. */
  announcement: string
  fileLinkContext: NativeChatFileLinkContext | null
  canStep: Record<StepDirection, boolean>
  onStep: (direction: StepDirection) => void
  onBlocked: () => void
  onClose: (reason: NativeChatGalleryCloseReason) => void
  onCloseAutoFocus: (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  const descriptionId = useId()
  const [menuOpen, setMenuOpen] = useState(false)
  const handingOff = useRef(false)
  const stepDirection = useRef<StepDirection | null>(null)
  const menuWasOpen = useRef(false)
  const { image } = entry
  const local = open && image.source.kind === 'local' ? image.source : null
  const read = useLocalImageSrcResult(
    local?.rawSrc,
    local?.filePath ?? '',
    local?.connectionId,
    local?.runtimeContext,
    local?.access,
    undefined,
    image.validatedSrc
  )
  const [loaded, setLoaded] = useState<{
    key: string
    cacheKey: string | null
    src?: string
    size?: PanZoomSize
  }>()
  const hasDecoded = open && loaded?.key === entry.key && loaded.cacheKey === read.cacheKey
  const decodedSrc = hasDecoded ? loaded.src : undefined
  const preview = read.status === 'loading' ? decodedSrc : undefined
  const original = image.source.kind === 'url' ? image.source.url : (preview ?? read.src)
  const { src: readySrc, blocked } = useNativeChatImageOriginal(
    original,
    decodedSrc ?? image.validatedSrc
  )
  // A changed file keeps its last picture until the new one is inspected.
  const readable = readySrc ?? (original && !blocked ? decodedSrc : undefined)
  // The payload that would not decode, not the image: a reread brings a new URL and another try.
  const [undecodable, setUndecodable] = useState<string | null>(null)
  const decoded = !readable || readable !== undecodable
  const src = decoded ? readable : undefined
  const readFailed = local !== null && read.status === 'failed'
  const failed = blocked || !decoded || readFailed
  const rejected = blocked || (!decoded && image.label !== undefined && !image.validatedSrc)
  useLayoutEffect(() => {
    if (open && rejected && !hasDecoded) {
      onBlocked()
    }
  }, [hasDecoded, onBlocked, open, rejected])
  if (loaded && !hasDecoded) {
    setLoaded(undefined)
  } else if (loaded?.src && decodedSrc !== src) {
    // Release the old URL but remember that this entry already opened.
    setLoaded({ key: loaded.key, cacheKey: loaded.cacheKey })
  }
  // A key lease alone cannot keep the decoded blob alive through a slow reread.
  useLayoutEffect(() => {
    if (read.cacheKey && decodedSrc) {
      return holdLocalImageUrl(decodedSrc)
    }
    return undefined
  }, [decodedSrc, read.cacheKey])
  const loadedOriginal = src === decodedSrc && (!local || read.status === 'ready') ? src : undefined

  // Pin the next image before the previous one lets go: releasing can prune and revoke it.
  const lease = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    const next = local
      ? acquireLocalImageSrcLease(
          local.rawSrc,
          local.filePath,
          local.connectionId,
          local.runtimeContext,
          local.access
        )
      : undefined
    const previous = lease.current
    lease.current = next
    previous?.()
  }, [local])
  useLayoutEffect(
    () => () => {
      lease.current?.()
      lease.current = undefined
    },
    []
  )

  useLayoutEffect(() => {
    const direction = stepDirection.current
    stepDirection.current = null
    const menuClosed = menuWasOpen.current && !menuOpen
    menuWasOpen.current = menuOpen
    // A closing menu restores its own trigger's focus on this commit.
    const content = document.querySelector('[data-native-chat-image-gallery]')
    if (!menuClosed && content instanceof HTMLElement) {
      recoverFocus(content, direction)
    }
  })

  const step = (direction: StepDirection): void => {
    setMenuOpen(false)
    stepDirection.current = direction
    onStep(direction)
  }
  const help = t(
    'components.native-chat.imageGallery.scopeHelp',
    "Images near this part of the chat when you opened the preview. Images further up or down aren't included. Close and reopen to update."
  )
  const chip = (text: string, status: boolean): React.ReactNode => (
    <span
      role={status ? 'status' : undefined}
      aria-busy={status ? undefined : true}
      className="flex max-w-full items-center gap-2 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
    >
      <span className="truncate">{text}</span>
      {status && read.cacheKey ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={read.retry}
        >
          {t('common.retry', 'Retry')}
        </Button>
      ) : null}
    </span>
  )

  const loading = chip(t('components.native-chat.imageGallery.loading', 'Loading image…'), false)
  const tooLargeToAnnotate =
    loaded?.size !== undefined &&
    loaded.size.width * loaded.size.height > NATIVE_CHAT_NOTES_MAX_SOURCE_PIXELS
  // Notes need a pointer and a keyboard, so phones view images only, as in the message's own viewer.
  const annotate =
    loadedOriginal &&
    entry.annotate &&
    !tooLargeToAnnotate &&
    !window.matchMedia('(pointer: coarse)').matches
      ? entry.annotate
      : null
  const startAnnotating = (): void => {
    if (!annotate) {
      return
    }
    // The image's row takes it first; only then does this viewer close, so the image is never left
    // with no viewer at all.
    if (!annotate()) {
      toast(
        t(
          'components.native-chat.imageGallery.annotateUnavailable',
          'This image is no longer on screen. Close the preview and open it again to annotate.'
        )
      )
      return
    }
    // The message's own viewer takes over: this one closes without handing focus back first.
    handingOff.current = true
    flushSync(() => {
      setMenuOpen(false)
      onClose('handoff')
    })
  }
  const annotateLabel = t('components.native-chat.notes.annotate', 'Annotate')

  return (
    <PanZoomImageDialog
      gallery
      canCopy={Boolean(loadedOriginal)}
      data-native-chat-image-gallery=""
      aria-describedby={descriptionId}
      open={open}
      onOpenChange={(next) => !next && onClose('user')}
      src={src}
      imageKey={entry.key}
      onImageError={() => setUndecodable(readable ?? null)}
      onImageLoad={(size) =>
        setLoaded(src ? { key: entry.key, cacheKey: read.cacheKey, src, size } : undefined)
      }
      title={image.title}
      showTitle
      fallback={
        failed
          ? chip(
              image.label
                ? t('components.native-chat.imageGallery.loadFailed', "Couldn't load {{name}}", {
                    name: image.label
                  })
                : t('components.native-chat.composer.imageUnavailable', 'Preview unavailable'),
              true
            )
          : loading
      }
      // A download takes a while; an in-memory local image shows within a frame, so no chip flashes.
      loadingFallback={src && /^https?:/i.test(src) ? loading : undefined}
      data-native-chat-copy-image-src={copyableNativeChatImageSrc(loadedOriginal)}
      onInteractOutside={keepPreviewOpenForChatMenu}
      onPrevious={canStep.previous ? () => step('previous') : null}
      onNext={canStep.next ? () => step('next') : null}
      onKeyDown={(event) => {
        if (
          annotate &&
          keybindingMatchesInput('C', event, getShortcutPlatform()) &&
          !(event.target instanceof Element && event.target.closest('[role=menu],[role=listbox]'))
        ) {
          event.preventDefault()
          startAnnotating()
          return
        }
        // Arrows inside the actions menu move through it, never through the images.
        if (
          (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
          (menuOpen ||
            (event.target instanceof Element && event.target.closest('[role=menu],[role=listbox]')))
        ) {
          event.preventDefault()
        }
      }}
      onCloseAutoFocus={(event) => {
        if (handingOff.current) {
          event.preventDefault()
        }
        onCloseAutoFocus(event)
      }}
      stepStatus={
        <span
          aria-hidden
          title={help}
          className="px-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >
          {position}
          <span className="max-[420px]:hidden"> </span>/
          <span className="max-[420px]:hidden"> </span>
          {count}
        </span>
      }
      liveContent={
        <>
          <p id={descriptionId} className="sr-only">
            {t(
              'components.native-chat.imageGallery.description',
              'Images in this view: {{position}} of {{count}}. {{help}}',
              {
                position,
                count,
                help
              }
            )}
          </p>
          <p className="sr-only" aria-live="polite" aria-atomic="true">
            {announcement}
          </p>
        </>
      }
      leadingToolbarActions={
        annotate ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="media-note"
                size="sm-toolbar-responsive"
                aria-label={annotateLabel}
                aria-keyshortcuts="C"
                onClick={startAnnotating}
              >
                <MessageSquare aria-hidden className="size-3.5" />
                <span className="max-[601px]:hidden">{annotateLabel}</span>
                <ShortcutKeyCombo
                  className="max-[601px]:hidden"
                  size="compact"
                  keys={['C']}
                  onFill
                />
              </Button>
            </TooltipTrigger>
            <ImagePreviewTooltipContent side="bottom" sideOffset={4} className="min-[601px]:hidden">
              <span className="flex items-center gap-2">
                {annotateLabel}
                <ShortcutKeyCombo size="compact" keys={['C']} />
              </span>
            </ImagePreviewTooltipContent>
          </Tooltip>
        ) : null
      }
      toolbarActions={
        <>
          {loadedOriginal ? (
            <NativeChatImageDownloadButton
              src={loadedOriginal}
              title={image.title}
              source={
                image.source.kind === 'local'
                  ? { path: image.source.filePath }
                  : { url: image.source.url }
              }
            />
          ) : null}
          {image.actions ? (
            <NativeChatImageActionsMenu
              href={image.actions.href}
              isFile={image.actions.isFile}
              fileLinkContext={fileLinkContext}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              restoresFocus={() => !handingOff.current && open}
              onRun={(action) => {
                handingOff.current = true
                flushSync(() => {
                  setMenuOpen(false)
                  onClose('handoff')
                })
                void action.run()
              }}
            />
          ) : null}
        </>
      }
    />
  )
}
