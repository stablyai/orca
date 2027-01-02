import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getGitHubMarkdownImageUrlState } from './github-markdown-image-url'
import { buildRichMarkdownImageInsertContent } from '@/components/editor/rich-markdown/images/rich-markdown-image-insert-content'

export function useImageInput(
  rootRef: React.RefObject<HTMLDivElement | null>,
  editorRef: React.MutableRefObject<Editor | null>,
  disabledRef: React.MutableRefObject<boolean>,
  onOpen?: () => void
): {
  imageUrl: string
  imageInputOpen: boolean
  imageInputRef: React.RefObject<HTMLInputElement | null>
  openImagePicker: () => void
  closeImagePicker: () => void
  setImageUrl: (value: string) => void
  insertImageUrl: () => void
} {
  const [imageInputOpen, setImageInputOpen] = useState(false)
  const [imageUrl, setImageUrl] = useState('')
  const imageInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!imageInputOpen) {
      return
    }
    const frame = requestAnimationFrame(() => imageInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [imageInputOpen])

  const closeImagePicker = useCallback(() => {
    setImageInputOpen(false)
    const editor = editorRef.current
    if (!disabledRef.current && editor && !editor.isDestroyed && editor.view.dom.isConnected) {
      // Focus synchronously before the image bar unmounts so typing immediately lands in the editor.
      editor.view.focus()
    }
  }, [disabledRef, editorRef])

  useEffect(() => {
    if (!imageInputOpen) {
      return
    }
    // Capture ahead of wrapping Radix dialogs so Escape closes the image bar first.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
        return
      }
      const target = event.target
      if (!(target instanceof Node) || !rootRef.current?.contains(target)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        closeImagePicker()
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [closeImagePicker, imageInputOpen, rootRef])

  const insertImageUrl = useCallback(() => {
    const editor = editorRef.current
    const imageUrlState = getGitHubMarkdownImageUrlState(imageUrl)
    if (!editor || imageUrlState.status !== 'valid') {
      return
    }
    editor
      .chain()
      .focus()
      .insertContent(
        buildRichMarkdownImageInsertContent(editor, editor.state.selection.from, {
          src: imageUrlState.url
        })
      )
      .run()
    setImageUrl('')
    setImageInputOpen(false)
  }, [imageUrl, editorRef])

  const openImagePicker = useCallback(() => {
    if (!disabledRef.current) {
      setImageInputOpen(true)
      onOpen?.()
    }
  }, [disabledRef, onOpen])

  return {
    imageUrl,
    imageInputOpen,
    imageInputRef,
    openImagePicker,
    closeImagePicker,
    setImageUrl,
    insertImageUrl
  }
}
