import React, { useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Input } from '@/components/ui/input'
import { applyRichMarkdownLinkSave } from '@/components/editor/rich-markdown/links/useLinkBubble'
import { useTranslate } from '@/i18n/use-translate'

type LinkTarget = { from: number; to: number; doc: ProseMirrorNode }

/** Asks for a link URL; Electron has no window.prompt (it returns null). */
export function LinearIssueLinkPopover({
  editor,
  disabled,
  renderButton
}: {
  editor: Editor | null
  disabled: boolean
  renderButton: (openLinkInput: () => void) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  // The target is the text selected when Link was pressed; a save rollback that replaces the description voids it.
  const [link, setLink] = useState<{ draft: string; target: LinkTarget } | null>(null)
  const focusEditorOnCloseRef = useRef(false)
  const close = (): void => setLink(null)
  const openLinkInput = (): void => {
    if (editor) {
      const { from, to } = editor.state.selection
      setLink({ draft: '', target: { from, to, doc: editor.state.doc } })
    }
  }
  const submit = (): void => {
    const href = link?.draft.trim()
    if (!href) {
      close()
      return
    }
    if (!editor || disabled) {
      // Opening this field blurs the editor and starts a save; keep the URL until it settles.
      return
    }
    const target = link?.target
    if (!target || !editor.state.doc.eq(target.doc)) {
      close()
      return
    }
    editor.chain().setTextSelection({ from: target.from, to: target.to }).run()
    if (applyRichMarkdownLinkSave(editor, href)) {
      close()
    }
  }
  return (
    <Popover open={link !== null} onOpenChange={(open) => !open && close()}>
      <PopoverAnchor asChild>
        <span className="inline-flex">{renderButton(openLinkInput)}</span>
      </PopoverAnchor>
      <PopoverContent
        align="end"
        className="w-72"
        onEscapeKeyDown={() => {
          focusEditorOnCloseRef.current = true
        }}
        onCloseAutoFocus={(event) => {
          // No trigger to return to: keep the clicked target or the linked text, and go back to the editor on Escape.
          event.preventDefault()
          if (focusEditorOnCloseRef.current) {
            focusEditorOnCloseRef.current = false
            editor?.commands.focus()
          }
        }}
      >
        <form
          className="flex items-center gap-2 p-2"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <Input
            autoFocus
            aria-label={t(
              'auto.components.LinearIssueMarkdownDescriptionEditor.5c16ec8f14',
              'Link URL'
            )}
            placeholder="https://"
            value={link?.draft ?? ''}
            onChange={(event) => {
              const draft = event.target.value
              setLink((current) => (current ? { ...current, draft } : current))
            }}
            density="compact"
          />
        </form>
      </PopoverContent>
    </Popover>
  )
}
