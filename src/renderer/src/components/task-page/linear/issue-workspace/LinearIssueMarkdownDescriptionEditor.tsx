import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import 'katex/dist/katex.min.css'
import '@/assets/rich-markdown-editor.css'
import { useTranslation } from 'react-i18next'
import { EditorContent, useEditor } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import { EditorState } from '@tiptap/pm/state'
import Placeholder from '@tiptap/extension-placeholder'
import { LoaderCircle } from 'lucide-react'

import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown/schema/rich-markdown-extensions'
import { setRichMarkdownImageResolverContext } from '@/components/editor/rich-markdown/images/rich-markdown-image-context'
import { encodeLoadedMarkdownForRichEditor } from '@/components/editor/rich-markdown/raw-source/raw-markdown-html'
import { getRichMarkdownRoundTripOutput } from '@/components/editor/markdown/render-mode/markdown-round-trip'
import { reconcileSerializedMarkdown } from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'
import { replaceChangedRichMarkdown } from '@/components/editor/rich-markdown/document/rich-markdown-changed-ranges'
import { keepLoadedCodeEmphasis } from '@/components/editor/rich-markdown/document/rich-markdown-code-emphasis'
import {
  createRichMarkdownEditorCodec,
  type RichMarkdownEditorCodec
} from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { LinearIssueMarkdownToolbar } from '@/components/task-page/linear/issue-workspace/LinearIssueMarkdownToolbar'
import { RichMarkdownTableControls } from '@/components/editor/rich-markdown/tables/RichMarkdownTableControls'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRichMarkdownSpellcheckAttribute,
  useRichMarkdownSpellcheckAttribute
} from '@/components/editor/rich-markdown/instance/rich-markdown-spellcheck'
import { recomputeOn } from '@/lib/recompute-on'
import { useLatestHandler } from '@/lib/use-latest-handler'

// Blur waits for the reparse; longer nested lists can take more than 16 ms.
const MAX_RECONCILED_DESCRIPTION_LENGTH = 6_000

type LinearIssueMarkdownDescriptionEditorProps = {
  value: string
  savedValue: string
  imageUrls?: Record<string, string>
  onChange: (value: string) => void
  onSave: (value: string) => void
  /** Reads the text to save, with the lines nobody edited as they were loaded. */
  readTextRef: React.Ref<() => string>
  density: 'page' | 'drawer'
  disabled: boolean
  submitShortcutLabel: string
}

function createLinearIssueMarkdownExtensions(codec: RichMarkdownEditorCodec) {
  const extensions = createRichMarkdownExtensions({ codec })
  return [
    ...extensions,
    Placeholder.configure({
      placeholder: translate(
        'auto.components.LinearIssueMarkdownDescriptionEditor.4f2fddc2b7',
        'No description provided.'
      )
    })
  ]
}

function readLoadedDescription(editor: Editor, value: string) {
  keepLoadedCodeEmphasis(editor.state.doc)
  return { value, markdown: editor.getMarkdown() }
}

/** Linear may return a saved text in another Markdown style. */
function isSameDescription(a: string, b: string): boolean {
  const inEditorStyle = (text: string) => (getRichMarkdownRoundTripOutput(text) ?? text).trimEnd()
  return a === b || inEditorStyle(a) === inEditorStyle(b)
}

function forgetUndoHistory(editor: Editor): void {
  const { doc, selection, plugins } = editor.state
  editor.view.updateState(EditorState.create({ doc, selection, plugins }))
}

function loadDescription(editor: Editor, value: string, codec: RichMarkdownEditorCodec) {
  editor.commands.setContent(encodeLoadedMarkdownForRichEditor(value, codec), {
    contentType: 'markdown',
    emitUpdate: false
  })
  return readLoadedDescription(editor, value)
}

export function LinearIssueMarkdownDescriptionEditor({
  value,
  savedValue,
  imageUrls,
  onChange,
  onSave,
  readTextRef,
  density,
  disabled,
  submitShortcutLabel
}: LinearIssueMarkdownDescriptionEditorProps): React.JSX.Element {
  const t = useTranslate()
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const lastEditorMarkdownRef = useRef(value)
  const loadedRef = useRef({ value, markdown: value })
  // Linear's text when the draft last matched it; a save on its way can still be refused.
  const startedFromRef = useRef(savedValue)
  const editorScrollRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const mirroredMarkdownFocusRef = useRef(false)
  const richMarkdownSpellcheckEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.richMarkdownSpellcheckEnabled ?? true
  )
  // Recreate the private Marked registry with Tiptap on language changes to avoid accumulating tokenizers.
  const codec = useMemo(
    () => recomputeOn([language], () => createRichMarkdownEditorCodec()),
    [language]
  )
  const [initialEncoded, setInitialEncoded] = useState(() => ({
    codec,
    content: encodeLoadedMarkdownForRichEditor(value, codec)
  }))
  if (initialEncoded.codec !== codec) {
    setInitialEncoded({ codec, content: encodeLoadedMarkdownForRichEditor(value, codec) })
  }
  const discardDraft = useLatestHandler(() => {
    const current = editorRef.current
    if (!current) {
      return
    }
    // Blur saves the draft, so the saved description must be back before it.
    loadedRef.current = loadDescription(current, savedValue, codec)
    if (!isSameDescription(startedFromRef.current, savedValue)) {
      // Undo would put the dropped text back over what others wrote since.
      forgetUndoHistory(current)
    }
    current.commands.blur()
  })
  const editorProps = useMemo(
    () => ({
      attributes: {
        class: 'rich-markdown-editor',
        spellcheck: getRichMarkdownSpellcheckAttribute(richMarkdownSpellcheckEnabled),
        'aria-label': t(
          'auto.components.LinearIssueWorkspace.issueDescriptionLabel',
          'Issue description'
        )
      },
      handleKeyDown: (_view: unknown, event: KeyboardEvent) => {
        if (
          event.key === 'Escape' &&
          !isImeOwnedKeyboardEvent(event) &&
          editorRef.current?.view.composing !== true
        ) {
          event.preventDefault()
          discardDraft()
          return true
        }
        if (!isScreenSubmitShortcut(event)) {
          return false
        }
        event.preventDefault()
        editorRef.current?.commands.blur()
        return true
      }
    }),
    [discardDraft, richMarkdownSpellcheckEnabled, t]
  )
  const mirrorMarkdownEditorFocus = (focused: boolean): void => {
    mirroredMarkdownFocusRef.current = focused
    window.api.ui.setMarkdownEditorFocused(focused)
  }
  // Language keys editor recreation because Tiptap freezes translated extension options.
  const linearIssueMarkdownExtensions = useMemo(
    () => recomputeOn([language], () => createLinearIssueMarkdownExtensions(codec)),
    [codec, language]
  )

  // Why: the editor rewrites Markdown in its own style, so text it loaded must be reported as it was stored.
  const toStoredMarkdown = (source: Editor): string => {
    const markdown = source.getMarkdown()
    const loaded = loadedRef.current
    return markdown.trimEnd() === loaded.markdown.trimEnd() ? loaded.value : markdown
  }

  const readTextToSave = (source: Editor): string => {
    const loaded = loadedRef.current
    const text = reconcileSerializedMarkdown({
      originalSource: loaded.value,
      baseCanonical: loaded.markdown.trimEnd(),
      edited: source.getMarkdown().trimEnd(),
      roundTrip: getRichMarkdownRoundTripOutput,
      maxLength: MAX_RECONCILED_DESCRIPTION_LENGTH
    })
    // Saves drop trailing whitespace; a draft that kept it would count as edited for good.
    return text === loaded.value ? text : text.trimEnd()
  }

  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions: linearIssueMarkdownExtensions,
      content: initialEncoded.content,
      contentType: 'markdown',
      editable: !disabled,
      editorProps,
      onFocus: () => {
        mirrorMarkdownEditorFocus(true)
      },
      onBlur: ({ editor: nextEditor }) => {
        mirrorMarkdownEditorFocus(false)
        const nextValue = readTextToSave(nextEditor)
        lastEditorMarkdownRef.current = nextValue
        onChange(nextValue)
        onSave(nextValue)
      },
      onDestroy: () => {
        if (mirroredMarkdownFocusRef.current) {
          mirrorMarkdownEditorFocus(false)
        }
      },
      onUpdate: ({ editor: nextEditor }) => {
        const nextValue = toStoredMarkdown(nextEditor)
        lastEditorMarkdownRef.current = nextValue
        onChange(nextValue)
      }
    },
    [codec, language]
  )
  useRichMarkdownSpellcheckAttribute(editor, richMarkdownSpellcheckEnabled)
  useImperativeHandle(readTextRef, () => () => (editor ? readTextToSave(editor) : value))

  useEffect(() => {
    if (editor) {
      setRichMarkdownImageResolverContext(editor, { filePath: '', imageUrls })
    }
  }, [editor, imageUrls])

  useEffect(() => {
    editorRef.current = editor
    if (editor) {
      loadedRef.current = readLoadedDescription(editor, lastEditorMarkdownRef.current)
    }
  }, [editor])

  useEffect(() => {
    if (!disabled && value.trimEnd() === savedValue.trimEnd()) {
      startedFromRef.current = savedValue
    }
  }, [disabled, savedValue, value])

  useEffect(() => {
    editor?.setEditable(!disabled, false)
  }, [disabled, editor])

  useEffect(() => {
    if (!editor || value === lastEditorMarkdownRef.current) {
      return
    }

    const currentMarkdown = editor.getMarkdown()
    if (currentMarkdown === value) {
      lastEditorMarkdownRef.current = value
      loadedRef.current = { value, markdown: value }
      return
    }

    // Follow Linear’s value on a teammate's change and optimistic rollback; the caret stays where it is.
    replaceChangedRichMarkdown(editor, encodeLoadedMarkdownForRichEditor(value, codec))
    loadedRef.current = readLoadedDescription(editor, value)
    lastEditorMarkdownRef.current = value
  }, [codec, editor, value])

  return (
    <div
      className={cn(
        'linear-issue-markdown-editor',
        density === 'page'
          ? 'linear-issue-markdown-editor-page'
          : 'linear-issue-markdown-editor-drawer',
        disabled && 'is-disabled'
      )}
    >
      <LinearIssueMarkdownToolbar editor={editor} disabled={disabled} />
      <div ref={editorScrollRef} className="linear-issue-markdown-scroll relative scrollbar-sleek">
        <EditorContent editor={editor} />
        <RichMarkdownTableControls
          disabled={disabled}
          editor={editor}
          scrollContainerRef={editorScrollRef}
        />
      </div>
      <div className="linear-issue-markdown-save-hint pointer-events-none absolute bottom-1.5 right-2 z-10 flex items-center gap-1.5 text-[10px] text-muted-foreground/75">
        <span className="flex items-center gap-1">
          <span>{submitShortcutLabel}</span>
          <span>
            {t('auto.components.LinearIssueMarkdownDescriptionEditor.a7301a11f3', 'save')}
          </span>
        </span>
        <span className="text-muted-foreground/35">·</span>
        <span>
          {t('auto.components.LinearIssueMarkdownDescriptionEditor.d9c47069ef', 'Markdown')}
        </span>
      </div>
      {disabled ? (
        <LoaderCircle className="absolute right-2 top-2 size-4 animate-spin text-muted-foreground" />
      ) : null}
    </div>
  )
}
