import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  acquireLocalImageSrcLease,
  useLocalImageSrcResult
} from '@/components/editor/document-images/useLocalImageSrc'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatFileLinkContext } from '../../../links/actions/native-chat-file-link-context'
import { NativeChatMediaViewer } from '../../notes/NativeChatMediaViewer'
import { copyableNativeChatImageSrc, keepPreviewOpenForChatMenu } from '../native-chat-image-copy'
import { NativeChatImageActionsMenu } from '../NativeChatImageActionsMenu'
import { ImageLabelChip } from '../transcript-image-source'
import type { NativeChatGalleryEntry } from './native-chat-image-gallery-capture'
import type { NativeChatGalleryCloseReason } from './NativeChatImageGallery'

type StepDirection = 'previous' | 'next'

export function NativeChatImageGalleryDialog({
  open,
  entry,
  position,
  count,
  announcement,
  fileLinkContext,
  root,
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
  /** The chat the images are in; notes made here go to its message box. */
  root: Element
  canStep: Record<StepDirection, boolean>
  onStep: (direction: StepDirection) => void
  onBlocked: () => void
  onClose: (reason: NativeChatGalleryCloseReason) => void
  onCloseAutoFocus: (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const handingOff = useRef(false)
  const opener = useMemo(() => ({ current: root }), [root])
  const { image, notes } = entry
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
  // While a local file is read again, its old bytes are only kept for notes already on it.
  const current = !local || read.status === 'ready'
  const src = image.source.kind === 'url' ? image.source.url : current ? (read.src ?? null) : null
  const readFailed = local !== null && read.status === 'failed'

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

  const step = (direction: StepDirection): void => {
    setMenuOpen(false)
    onStep(direction)
  }
  const help = t(
    'components.native-chat.imageGallery.scopeHelp',
    "Images near this part of the chat when you opened the preview. Images further up or down aren't included. Close and reopen to update."
  )

  return (
    <NativeChatMediaViewer
      open={open}
      onOpenChange={(next) => !next && onClose('user')}
      src={src}
      validatedSrc={image.validatedSrc}
      validatedPreviewSrc={image.validatedSrc}
      refreshingSrc={local && read.status === 'loading' ? read.src : undefined}
      imageKey={entry.key}
      imageFailed={readFailed}
      onRetryImage={local && read.cacheKey ? read.retry : undefined}
      // An image the chat has not shown yet that fails here is skipped. One it already showed (it
      // has a checked copy) stays, named as unavailable, with Retry for a local file.
      onImageRejected={readFailed || image.validatedSrc ? undefined : onBlocked}
      title={image.title}
      source={notes?.source ?? {}}
      opener={opener}
      // Web images would need a cross-origin read to draw, so they are view-only.
      annotatable={notes !== undefined}
      offset={notes?.offset}
      onPrevious={canStep.previous ? () => step('previous') : null}
      onNext={canStep.next ? () => step('next') : null}
      position={{ index: position - 1, count }}
      onInteractOutside={keepPreviewOpenForChatMenu}
      copySrc={copyableNativeChatImageSrc(src ?? undefined)}
      fallback={<ImageLabelChip label={image.label ?? image.title} />}
      loadingFallback={
        <ImageLabelChip
          label={t('components.native-chat.imageGallery.loading', 'Loading image…')}
        />
      }
      onCloseAutoFocus={(event) => {
        if (handingOff.current) {
          event.preventDefault()
        }
        onCloseAutoFocus(event)
      }}
      fileMenu={
        image.actions ? (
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
        ) : null
      }
    >
      <p className="sr-only">
        {t(
          'components.native-chat.imageGallery.description',
          'Images in this view: {{position}} of {{count}}. {{help}}',
          { position, count, help }
        )}
      </p>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
    </NativeChatMediaViewer>
  )
}
