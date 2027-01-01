import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { isNoteInFlight } from '@/store/slices/diff-comments/notes-send-in-flight'
import type {
  BrowserAnnotationIntent,
  BrowserPageAnnotation
} from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserPageAnnotationTrayProps } from '../describe-page/browser-page-types'
import { useBrowserAnnotationImages } from './delivery/use-browser-annotation-images'

/** The one note being edited in the list; its edit is stored when the user moves on to anything else. */
export function useAnnotationNoteEdit({
  browserAnnotations,
  worktreeId,
  handleUpdateBrowserAnnotation
}: Pick<
  BrowserPageAnnotationTrayProps,
  'browserAnnotations' | 'worktreeId' | 'handleUpdateBrowserAnnotation'
>) {
  /** The note as it was when its edit began; Cancel goes back to it. */
  const [editedFrom, setEditedFrom] = useState<BrowserPageAnnotation | null>(null)
  const [editComment, setEditComment] = useState('')
  const [editIntent, setEditIntent] = useState<BrowserAnnotationIntent>('change')
  const editImages = useBrowserAnnotationImages(worktreeId)

  const editedAnnotation = browserAnnotations.find(({ id }) => id === editedFrom?.id)
  const canStartEdit = !editImages.saving
  const canSaveEdit = canStartEdit && Boolean(editComment.trim())

  // Why: a delete or clear while a row is mid-edit must not leave edit state pointing at nothing.
  if (editedFrom && !editedAnnotation) {
    setEditedFrom(null)
    editImages.resetImages()
  }

  const handleStartEdit = (annotation: BrowserPageAnnotation): void => {
    if (!canStartEdit) {
      return
    }
    storeEdit()
    setEditedFrom(annotation)
    setEditComment(annotation.comment)
    setEditIntent(annotation.intent)
    editImages.resetImages(annotation.imagePaths)
  }

  const closeEdit = (): void => {
    setEditedFrom(null)
    editImages.resetImages()
  }

  const handleCancelEdit = (): void => {
    // Words already on their way to an agent cannot be taken back.
    if (
      editedFrom &&
      editedAnnotation &&
      editedAnnotation.payload !== editedFrom.payload &&
      !isNoteInFlight(editedAnnotation.payload)
    ) {
      handleUpdateBrowserAnnotation(
        editedFrom.id,
        editedFrom.comment,
        editedFrom.intent,
        editedFrom.imagePaths ?? []
      )
    }
    closeEdit()
  }

  const hasUnsavedEdit =
    editedAnnotation !== undefined &&
    Boolean(editComment.trim()) &&
    (editComment.trim() !== editedAnnotation.comment ||
      editIntent !== editedAnnotation.intent ||
      editImages.imagePaths.join('\n') !== (editedAnnotation.imagePaths ?? []).join('\n'))
  const storeEdit = (): void => {
    if (editedAnnotation && hasUnsavedEdit) {
      handleUpdateBrowserAnnotation(
        editedAnnotation.id,
        editComment.trim(),
        editIntent,
        editImages.imagePaths
      )
    }
  }
  const handleSaveEdit = (): void => {
    if (!canSaveEdit) {
      return
    }
    storeEdit()
    closeEdit()
  }

  const editFormRef = useRef<HTMLDivElement>(null)
  // The form stays open: closing it would move the pressed control away before the mouse is released.
  const storeWhenMovingOn = useEffectEvent((event: Event) => {
    // Delivery only removes the payload it sent, so replacing that one would bring the note back.
    if (
      event.target instanceof Node &&
      !editFormRef.current?.contains(event.target) &&
      !isNoteInFlight(editedAnnotation?.payload)
    ) {
      storeEdit()
    }
  })
  useEffect(() => {
    if (!hasUnsavedEdit) {
      return
    }
    // Send takes its prompt on pointerdown, before focus moves; focusin covers the keyboard.
    const onMovingOn = (event: Event): void => storeWhenMovingOn(event)
    document.addEventListener('pointerdown', onMovingOn, true)
    document.addEventListener('focusin', onMovingOn)
    return () => {
      document.removeEventListener('pointerdown', onMovingOn, true)
      document.removeEventListener('focusin', onMovingOn)
    }
  }, [hasUnsavedEdit])
  // Another tool, tab or workspace takes the list away.
  useSaveOnClose(hasUnsavedEdit ? storeEdit : null)

  return {
    editingAnnotationId: editedFrom?.id ?? null,
    editFormRef,
    editComment,
    setEditComment,
    editIntent,
    setEditIntent,
    editImages,
    canStartEdit,
    canSaveEdit,
    handleStartEdit,
    handleCancelEdit,
    handleSaveEdit
  }
}
