import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { getGitHubMarkdownImageUrlState } from './github-markdown-image-url'
import { buildRichMarkdownImageInsertContent } from '@/components/editor/rich-markdown/images/rich-markdown-image-insert-content'

export function useImageInput(
  editorRef: React.MutableRefObject<Editor | null>,
  disabledRef: React.MutableRefObject<boolean>,
  onOpen?: () => void
): {
  imageUrl: string
  imageInputOpen: boolean
  imageInputRef: React.RefObject<HTMLInputElement | null>
  openImagePicker: () => void
  setImageUrl: (value: string) => void
  setImageInputOpen: (open: boolean) => void
  insertImageUrl: () => void
} {
  const [imageInputOpen, setImageInputOpen] = useState(false)
  const [imageUrl, setImageUrl] = useState('')
  const imageInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (imageInputOpen) {
      requestAnimationFrame(() => imageInputRef.current?.focus())
    }
  }, [imageInputOpen])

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
    setImageUrl,
    setImageInputOpen,
    insertImageUrl
  }
}
