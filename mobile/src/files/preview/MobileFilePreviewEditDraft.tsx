import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { fileEditDraftKey } from '../../drafts/document-edit-draft-rows'
import {
  DocumentEditDraftOfferBar,
  type DocumentEditDraftCopyFeedback
} from '../../drafts/DocumentEditDraftOfferBar'
import {
  useDocumentEditDraft,
  type DocumentEditDraftOffer
} from '../../drafts/use-document-edit-draft'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { useWindowBottomKeyboardHeight } from '../../platform/keyboard/use-window-bottom-keyboard-height'
import { spacing } from '../../theme/mobile-theme'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import { resolveMarkdownFloatingActionsBottom } from '../session-documents/markdown-floating-actions-layout'

/** Artifacts key by absolute path and workspace files by relative path, which can never collide. */
export function filePreviewEditDraftKey(
  source: MobileFilePreviewSource | null,
  hostId: string | undefined,
  executionHost: string | undefined
): string | null {
  if (!source || !hostId) {
    return null
  }
  return fileEditDraftKey(
    { hostId, executionHost, worktreeId: source.worktreeId },
    source.source === 'terminalArtifact' ? source.absolutePath : source.relativePath
  )
}

/** Keeps the preview's unsaved edits in the device store, and offers back the ones a kill left. */
export function MobileFilePreviewEditDraft(props: {
  draftKey: string | null
  base: string | null
  editable: boolean
  live: string
  onRestore: (content: string) => void
  /** The bar shown when there is no offer, which would sit in the same place. */
  fallback?: ReactNode
}) {
  const { offer, restore, discardOffer } = useDocumentEditDraft(props)
  return offer ? (
    <OfferBar offer={offer} onDiscard={discardOffer} onRestore={restore} />
  ) : (
    (props.fallback ?? null)
  )
}

/** Where the preview's floating bars sit: above the keyboard while it is up. */
export function useFilePreviewFloatingBarBottom(): number {
  const insets = useSafeAreaInsets()
  return resolveMarkdownFloatingActionsBottom({
    keyboardLift: useWindowBottomKeyboardHeight(insets.bottom),
    restingBottom: insets.bottom + spacing.lg,
    liftedClearance: spacing.md
  })
}

function OfferBar(props: {
  offer: DocumentEditDraftOffer
  onDiscard: () => void
  onRestore: () => void
}) {
  const clipboard = useClipboardWriter()
  const [copyFeedback, setCopyFeedback] = useState<{
    status: DocumentEditDraftCopyFeedback
    content: string
  } | null>(null)
  const copyAttemptRef = useRef(0)
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  if (copyFeedback && copyFeedback.content !== props.offer.content) {
    setCopyFeedback(null)
  }

  useLayoutEffect(
    () => () => {
      copyAttemptRef.current += 1
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
    },
    [props.offer.content]
  )

  const showCopyFeedback = (
    status: DocumentEditDraftCopyFeedback,
    content: string,
    attempt: number
  ) => {
    setCopyFeedback({ status, content })
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null
      if (copyAttemptRef.current === attempt) {
        setCopyFeedback(null)
      }
    }, 1500)
  }

  const handleCopy = () => {
    const content = props.offer.content
    const attempt = ++copyAttemptRef.current
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
    void clipboard.writeText(content).then(
      () => {
        if (copyAttemptRef.current !== attempt) {
          return
        }
        showCopyFeedback('copied', content, attempt)
      },
      () => {
        if (copyAttemptRef.current !== attempt) {
          return
        }
        triggerError()
        showCopyFeedback('failed', content, attempt)
      }
    )
  }

  return (
    <DocumentEditDraftOfferBar
      {...props}
      bottom={useFilePreviewFloatingBarBottom()}
      copyFeedback={copyFeedback?.content === props.offer.content ? copyFeedback.status : null}
      onCopy={handleCopy}
    />
  )
}
