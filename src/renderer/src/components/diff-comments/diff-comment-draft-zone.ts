import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import { useCallback, useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import type { editor as monacoEditor } from 'monaco-editor'
import { onProgrammaticContentChange } from '../editor/model-lifetime/buffer-text/monaco-programmatic-sync'
import {
  renderDiffCommentDraftCard,
  type DiffCommentDraftCardContext
} from './diff-comment-zone-card'
import { remapDiffCommentDraft } from './diff-comment-draft-remap'
import { useEditorScopedDraftProtection } from './active-diff-comment-drafts'
import {
  captureDetachingDiffCommentSubmissions,
  runProtectedDiffCommentSubmit,
  useFailedDiffCommentSubmitQueue,
  type InFlightDiffCommentSubmission,
  type QueuedDiffCommentDraft
} from './diff-comment-draft-submit'
import { useUnmountedDiffCommentDrafts } from './diff-comment-unmounted-drafts'
import {
  createDiffCommentDraftZoneEntry,
  reanchorDiffCommentDraft,
  resizeDiffCommentZone,
  revealFocusedDiffCommentDraft,
  showOpenedDiffCommentDraft,
  snapshotDiffCommentDraft,
  teardownDiffCommentDraftZone,
  type CarriedDiffCommentDraft,
  type OpenDiffCommentDraft,
  type DraftZoneEntry
} from './diff-comment-view-zone-entry'

export type UseDiffCommentDraftZoneArgs = {
  /** Names the diffed file; a half-typed note outlives its editor under this key. */
  draftKey?: string
  editor: monacoEditor.ICodeEditor | null
  monacoModelIdentity?: string
  canOpenDraft?: boolean
  captureCreateComment?: boolean
  onCreateComment?: DraftZoneEntry['createComment']
  imageUploadAddress?: GitHubImageIntake['address']
  draftPlaceholder?: string
  draftSubmitLabel?: string
  onAddCommentClick?: (args: { lineNumber: number; startLine?: number; top: number }) => void
}

type DiffCommentDraftZoneHandle = {
  isDraftOpen: () => boolean
  onAddCommentClickRef: React.RefObject<
    (args: { lineNumber: number; startLine?: number; top: number }) => void
  >
}

export function useDiffCommentDraftZone({
  draftKey,
  editor,
  monacoModelIdentity,
  canOpenDraft = true,
  captureCreateComment = false,
  onCreateComment,
  imageUploadAddress,
  draftPlaceholder,
  draftSubmitLabel,
  onAddCommentClick
}: UseDiffCommentDraftZoneArgs): DiffCommentDraftZoneHandle {
  const draftZoneRef = useRef<DraftZoneEntry | null>(null)
  // Retain the only draft copy between card teardown and replacement.
  const pendingDraftRef = useRef<CarriedDiffCommentDraft | null>(null)
  // Keep in-flight submissions protected from parking across model-identity swaps until they settle.
  const inFlightSubmissionsRef = useRef<Map<object, InFlightDiffCommentSubmission>>(new Map())
  // Keep displaced failed submissions protected and recoverable without clobbering a newer draft.
  const failedSubmitQueueRef = useRef<QueuedDiffCommentDraft[]>([])
  const previousModelIdentityRef = useRef(monacoModelIdentity)
  const reanchorFrameRef = useRef<number | null>(null)
  const onAddCommentClickRef = useRef<
    (args: { lineNumber: number; startLine?: number; top: number }) => void
  >(() => {})

  // A save settling after unmount must not restore an undisposable retry card.
  const unmountedRef = useRef(false)
  const onCreateCommentRef = useRef(onCreateComment)
  const onLegacyAddCommentClickRef = useRef(onAddCommentClick)
  const getEditorDomNode = useCallback(() => editor?.getDomNode?.() ?? null, [editor])
  const setDraftProtection = useEditorScopedDraftProtection(editor ? getEditorDomNode : null)
  const syncDraftProtection = useCallback(
    (node?: Element | null): void => {
      if (unmountedRef.current) {
        return
      }
      setDraftProtection(
        draftZoneRef.current !== null ||
          pendingDraftRef.current !== null ||
          inFlightSubmissionsRef.current.size > 0 ||
          failedSubmitQueueRef.current.length > 0,
        node
      )
    },
    [setDraftProtection]
  )

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
    }
  }, [])
  useEffect(() => {
    onCreateCommentRef.current = onCreateComment
    onLegacyAddCommentClickRef.current = onAddCommentClick
  }, [onAddCommentClick, onCreateComment])
  const keepUnmountedDraft = useUnmountedDiffCommentDrafts({
    draftKey,
    editor: canOpenDraft ? editor : null,
    draftZoneRef,
    pendingDraftRef,
    inFlightSubmissionsRef,
    failedSubmitQueueRef,
    onCreateCommentRef
  })
  const isDraftOpen = useCallback((): boolean => draftZoneRef.current !== null, [])
  const cancelReanchorFrame = useCallback((): void => {
    if (reanchorFrameRef.current !== null) {
      cancelAnimationFrame(reanchorFrameRef.current)
      reanchorFrameRef.current = null
    }
  }, [])
  const disposeDraftZone = useCallback(
    (focusEditor = false): void => {
      const entry = draftZoneRef.current
      if (!entry) {
        return
      }
      captureDetachingDiffCommentSubmissions(inFlightSubmissionsRef.current, entry)
      draftZoneRef.current = null
      teardownDiffCommentDraftZone(entry, focusEditor)
      syncDraftProtection()
    },
    [syncDraftProtection]
  )
  const reopenDraftRef = useRef<(pending: CarriedDiffCommentDraft) => boolean>(() => false)
  const { promoteNextFailedSubmit, restoreFailedSubmit } = useFailedDiffCommentSubmitQueue({
    unmountedRef,
    keepUnmountedDraft,
    draftZoneRef,
    pendingDraftRef,
    failedSubmitQueueRef,
    reopenDraftRef,
    syncDraftProtection
  })

  const openDraft = useCallback<OpenDiffCommentDraft>(
    (
      requestedDraft,
      initialBody = '',
      capturedCreateComment = onCreateCommentRef.current,
      restore
    ) => {
      const model = editor?.getModel()
      if (!editor || !model || !capturedCreateComment || !canOpenDraft) {
        return false
      }

      const baseLines = model.getLinesContent()
      const draft = restore
        ? remapDiffCommentDraft(requestedDraft, restore.baseLines, baseLines)
        : requestedDraft
      disposeDraftZone()
      let cardWidth = 0
      editor.changeViewZones((accessor) => {
        const entry = createDiffCommentDraftZoneEntry(
          editor,
          accessor,
          draft,
          baseLines,
          initialBody,
          capturedCreateComment,
          restore
        )
        draftZoneRef.current = entry
        syncDraftProtection(editor.getDomNode?.() ?? null)

        const card: DiffCommentDraftCardContext = {
          imageUploadAddress,
          placeholder: draftPlaceholder,
          submitLabel: draftSubmitLabel,
          initialBody,
          onBodyChange: (body) => {
            if (draftZoneRef.current === entry) {
              entry.body = body
            }
          },
          resizeZone: () => {
            if (draftZoneRef.current === entry) {
              // Monaco calls onDomNodeTop before unhiding the zone, so the card's first layout is the first focusable point.
              entry.delegate.focusDraft()
              resizeDiffCommentZone(editor, entry)
              // Only typing scrolls: not a refresh, and not a pane that got narrower. A hidden card has no width.
              const width = entry.domNode.firstElementChild?.clientWidth ?? 0
              if (entry.body !== initialBody && (cardWidth === 0 || width === cardWidth)) {
                revealFocusedDiffCommentDraft(entry)
              }
              cardWidth = width || cardWidth
            }
          },
          onCancel: () => {
            disposeDraftZone(true)
            promoteNextFailedSubmit()
          },
          onSubmit: async (body) => {
            const createComment = captureCreateComment
              ? entry.createComment
              : onCreateCommentRef.current
            if (!createComment) {
              return false
            }
            return runProtectedDiffCommentSubmit({
              entry,
              lineNumber: entry.draft.lineNumber,
              startLine: entry.draft.startLine,
              body,
              createComment,
              inFlightSubmissions: inFlightSubmissionsRef.current,
              editorDomNode: editor.getDomNode?.() ?? null,
              isCurrentEntry: () => draftZoneRef.current === entry,
              disposeDraftZone,
              onSubmitSettledSuccess: promoteNextFailedSubmit,
              restoreFailedSubmit,
              syncDraftProtection
            })
          }
        }
        entry.renderCard = () => renderDiffCommentDraftCard(entry.root, entry.draft, card)
        entry.renderCard()
      })
      // The re-anchor frame drops its draft only after a card actually mounts.
      return draftZoneRef.current !== null
    },
    [
      canOpenDraft,
      captureCreateComment,
      disposeDraftZone,
      imageUploadAddress,
      draftPlaceholder,
      draftSubmitLabel,
      editor,
      promoteNextFailedSubmit,
      restoreFailedSubmit,
      syncDraftProtection
    ]
  )

  useEffect(() => {
    reopenDraftRef.current = (pending) =>
      openDraft(pending.draft, pending.body, pending.createComment, pending)
  }, [openDraft])

  // Keep the stash until mounting succeeds; the editor may still be refreshing on the first frame.
  const scheduleReanchor = useCallback((): void => {
    if (reanchorFrameRef.current !== null) {
      return
    }
    reanchorFrameRef.current = requestAnimationFrame(() => {
      reanchorFrameRef.current = null
      const pending = pendingDraftRef.current
      if (pending && reopenDraftRef.current(pending)) {
        pendingDraftRef.current = null
        syncDraftProtection()
      }
    })
  }, [syncDraftProtection])

  const openDraftFromArgs = useCallback(
    (args: { lineNumber: number; startLine?: number; top: number }): void => {
      if (!canOpenDraft) {
        return
      }
      if (!onCreateCommentRef.current) {
        onLegacyAddCommentClickRef.current?.(args)
        return
      }
      const current = draftZoneRef.current
      const pending = pendingDraftRef.current
      // A submitting card's text is already on its way to the store; carrying it would post it twice.
      const carriedBody =
        (current && !current.submitting ? current.body : '') || pending?.body || ''
      // A new anchor must cancel any frame that would move the card back.
      cancelReanchorFrame()
      pendingDraftRef.current = null
      const createComment = current?.createComment ?? pending?.createComment
      const target = { lineNumber: args.lineNumber, startLine: args.startLine }
      // The card must exist before the next key is typed, so it can't wait for a render.
      flushSync(() => openDraft(target, carriedBody, createComment))
      const opened = draftZoneRef.current
      if (editor && opened && opened !== current) {
        showOpenedDiffCommentDraft(editor, opened)
      } else {
        pendingDraftRef.current = pending
      }
      syncDraftProtection()
    },
    [canOpenDraft, cancelReanchorFrame, editor, openDraft, syncDraftProtection]
  )

  useEffect(() => {
    onAddCommentClickRef.current = openDraftFromArgs
  }, [openDraftFromArgs])

  useEffect(() => {
    if (previousModelIdentityRef.current === monacoModelIdentity) {
      return
    }
    previousModelIdentityRef.current = monacoModelIdentity
    cancelReanchorFrame()
    const current = draftZoneRef.current
    if (current) {
      // In-flight saves restore their own failures; carrying their text would allow duplicate submission.
      if (!current.submitting) {
        pendingDraftRef.current = snapshotDiffCommentDraft(current)
      }
      disposeDraftZone()
    }
    if (pendingDraftRef.current) {
      scheduleReanchor()
    }
  }, [cancelReanchorFrame, disposeDraftZone, monacoModelIdentity, scheduleReanchor])

  // Combined-diff refreshes briefly clear the editor ref; retry carried drafts when its replacement arrives.
  useEffect(() => {
    if (editor && canOpenDraft && pendingDraftRef.current) {
      scheduleReanchor()
      return cancelReanchorFrame
    }
    return undefined
  }, [cancelReanchorFrame, canOpenDraft, editor, scheduleReanchor])

  useEffect(() => {
    if (!editor) {
      return
    }
    const outsideText = onProgrammaticContentChange(editor, () => {
      if (draftZoneRef.current) {
        reanchorDiffCommentDraft(draftZoneRef.current)
      }
    })
    return () => outsideText.dispose()
  }, [editor])

  useEffect(() => {
    if (!editor) {
      return
    }
    return () => {
      cancelReanchorFrame()
      // Runs before the identity effect on a same-render swap, so stash here or the draft is lost.
      const current = draftZoneRef.current
      if (!unmountedRef.current && current && !current.submitting) {
        pendingDraftRef.current = snapshotDiffCommentDraft(current)
      }
      disposeDraftZone(false)
    }
  }, [cancelReanchorFrame, disposeDraftZone, editor])

  return { isDraftOpen, onAddCommentClickRef }
}
