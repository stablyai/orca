import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import 'katex/dist/katex.min.css'
import '@/assets/rich-markdown-editor.css'
import { useEditor, type Editor } from '@tiptap/react'

import Placeholder from '@tiptap/extension-placeholder'
import { Paperclip } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown/schema/rich-markdown-extensions'
import { RichMarkdownToolbar } from '@/components/editor/rich-markdown/commands/RichMarkdownToolbar'
import {
  getLinkBubblePosition,
  RichMarkdownLinkBubble,
  type LinkBubbleState
} from '@/components/editor/rich-markdown/links/RichMarkdownLinkBubble'
import { encodeRawMarkdownHtmlForRichEditor } from '@/components/editor/rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import {
  createEditableMarkdownLinkBubble,
  getRichMarkdownSelectionLinkBubble
} from '@/components/editor/rich-markdown/links/rich-markdown-selected-link-actions'
import { isLinkEditorShortcut } from '@/components/editor/rich-markdown/links/rich-markdown-link-editor-shortcut'
import { useLinkBubble } from '@/components/editor/rich-markdown/links/useLinkBubble'
import { normalizeSoftBreaks } from '@/components/editor/rich-markdown/schema/rich-markdown-normalize'
import { GitHubMarkdownComposerPreviewPane } from '@/components/github/github-markdown-composer-preview-pane'
import { GitHubMarkdownComposerEditorPane } from '@/components/github/GitHubMarkdownComposerEditorPane'
import { createGitHubMarkdownPaste } from '@/components/github/github-composer-markdown-paste'
import {
  GitHubMarkdownComposerTabbar,
  type ComposerTab
} from '@/components/github/github-markdown-composer-tabbar'
import { GitHubMarkdownImageInput } from './github-markdown-image-input'
import { useImageInput } from '@/components/github/use-image-input'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRichMarkdownSpellcheckAttribute,
  useRichMarkdownSpellcheckAttribute
} from '@/components/editor/rich-markdown/instance/rich-markdown-spellcheck'
import { createGitHubComposerLinkEventHandlers } from './github-markdown-composer-link-events'
import { useGitHubImagePaste } from './use-github-image-paste'
import { getMarkdownRichModeUnsupportedReason } from '@/components/editor/markdown/render-mode/markdown-rich-mode'
import {
  editorErrorAttributes,
  GITHUB_MARKDOWN_COMPOSER_FRAME_CLASS_NAME,
  GitHubMarkdownSourceComposer,
  type GitHubMarkdownSourceComposerProps
} from './github-markdown-source-composer'

type GitHubMarkdownComposerProps = GitHubMarkdownSourceComposerProps & {
  layout?: 'stacked' | 'tabbed'
  previewGithubRepo?: GitHubOwnerRepo | null
}

export function GitHubMarkdownComposer(props: GitHubMarkdownComposerProps): React.JSX.Element {
  // Why: as Markdown files open in code mode, text the rich editor would rewrite (footnotes, HTML it can't keep) stays source.
  const [sourceOnly] = useState(
    () => getMarkdownRichModeUnsupportedReason(props.value, { frontMatter: false }) !== null
  )
  const Composer = sourceOnly ? GitHubMarkdownSourceComposer : GitHubRichMarkdownComposer
  return <Composer {...props} />
}

function GitHubRichMarkdownComposer({
  errorId,
  imageUploadAddress,
  onImageUploadPendingChange,
  value,
  onChange,
  placeholder,
  minHeightClassName = 'min-h-32',
  className,
  disabled = false,
  autoFocus = false,
  onSubmitShortcut,
  layout = 'stacked',
  previewGithubRepo = null
}: GitHubMarkdownComposerProps): React.JSX.Element {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const applyingExternalValueRef = useRef(false)
  const lastSyncedMarkdownRef = useRef(value)
  const onChangeRef = useRef(onChange)
  const onSubmitShortcutRef = useRef(onSubmitShortcut)
  const disabledRef = useRef(disabled)
  const isEditingLinkRef = useRef(false)
  const mirroredMarkdownFocusRef = useRef(false)
  const imageInputOpenRef = useRef(false)
  const richMarkdownSpellcheckEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.richMarkdownSpellcheckEnabled ?? true
  )
  const [activeTab, setActiveTab] = useState<ComposerTab>('write')
  const [linkBubble, setLinkBubble] = useState<LinkBubbleState | null>(null)
  const [isEditingLink, setIsEditingLink] = useState(false)
  const isTabbed = layout === 'tabbed'
  const codec = useMemo(() => createRichMarkdownEditorCodec(), [])
  const images = useGitHubImagePaste(
    rootRef,
    editorRef,
    imageUploadAddress,
    onImageUploadPendingChange,
    !disabled && (!isTabbed || activeTab === 'write')
  )

  const {
    imageUrl,
    imageInputOpen,
    imageInputRef,
    openImagePicker,
    setImageUrl,
    setImageInputOpen,
    insertImageUrl
  } = useImageInput(editorRef, disabledRef, () => setActiveTab('write'))

  useLayoutEffect(() => {
    onChangeRef.current = onChange
    onSubmitShortcutRef.current = onSubmitShortcut
    disabledRef.current = disabled
    isEditingLinkRef.current = isEditingLink
    imageInputOpenRef.current = imageInputOpen
  }, [disabled, imageInputOpen, isEditingLink, onChange, onSubmitShortcut])

  const extensions = useMemo(
    () => [
      ...createRichMarkdownExtensions({ codec, allowBase64Images: false, imageErrorLink: true }),
      images.extension,
      Placeholder.configure({
        includeChildren: true,
        placeholder
      })
    ],
    [codec, placeholder, images.extension]
  )

  const cancelHoverBubbleRef = useRef<() => void>(() => {})
  const closeLinkBubble = useCallback(() => {
    cancelHoverBubbleRef.current()
    setIsEditingLink(false)
    setLinkBubble(null)
  }, [])
  const openLinkEditor = useCallback(() => {
    const currentEditor = editorRef.current
    if (!currentEditor || disabledRef.current) {
      return
    }
    const selectionBubble = getRichMarkdownSelectionLinkBubble(currentEditor, rootRef.current)
    if (selectionBubble && selectionBubble.kind === 'markdown') {
      cancelHoverBubbleRef.current()
      setLinkBubble(selectionBubble)
      setIsEditingLink(true)
      return
    }
    const position = getLinkBubblePosition(currentEditor, rootRef.current)
    if (!position) {
      currentEditor.commands.focus()
      return
    }
    cancelHoverBubbleRef.current()
    setLinkBubble(createEditableMarkdownLinkBubble('', position))
    setIsEditingLink(true)
  }, [])

  const [linkEvents] = useState(() => createGitHubComposerLinkEventHandlers(closeLinkBubble))
  // Main resolves Mod+B/K before the renderer and skips them only while it knows a Markdown editor has focus.
  const mirrorMarkdownEditorFocus = (focused: boolean): void => {
    mirroredMarkdownFocusRef.current = focused
    window.api.ui.setMarkdownEditorFocused(focused)
  }

  // Encode initial markdown once; subsequent external value sync runs in the effect below.
  const [initialContent] = useState(() => encodeRawMarkdownHtmlForRichEditor(value, codec))
  const [markdownPaste] = useState(() => createGitHubMarkdownPaste(codec))
  const editorProps = useMemo(
    () => ({
      handleDOMEvents: {
        paste: images.handlePaste,
        ...linkEvents.domEvents
      },
      handleClick: linkEvents.handleProseMirrorClick,
      transformPastedHTML: images.transformPastedHTML,
      transformPastedText: markdownPaste.transformPastedText,
      handleDrop: markdownPaste.handleDrop,
      handlePaste: (view: Editor['view'], event: ClipboardEvent) =>
        markdownPaste.handlePaste(editorRef.current, view, event),
      attributes: {
        ...editorErrorAttributes(errorId),
        class: cn('rich-markdown-editor github-markdown-composer-editor', minHeightClassName),
        spellcheck: getRichMarkdownSpellcheckAttribute(richMarkdownSpellcheckEnabled)
      },
      handleKeyDown: (_view: unknown, event: KeyboardEvent) => {
        if (isScreenSubmitShortcut(event)) {
          const submit = onSubmitShortcutRef.current
          if (submit) {
            event.preventDefault()
            event.stopPropagation()
            if (!images.pending.current) {
              submit()
            }
            return true
          }
        }
        if (isLinkEditorShortcut(event, getShortcutPlatform())) {
          event.preventDefault()
          event.stopPropagation()
          openLinkEditor()
          return true
        }
        if (event.key === 'Escape' && imageInputOpenRef.current) {
          event.preventDefault()
          event.stopPropagation()
          setImageInputOpen(false)
          return true
        }
        return false
      }
    }),
    [
      errorId,
      images.handlePaste,
      images.pending,
      images.transformPastedHTML,
      linkEvents.domEvents,
      linkEvents.handleProseMirrorClick,
      markdownPaste,
      minHeightClassName,
      openLinkEditor,
      richMarkdownSpellcheckEnabled,
      setImageInputOpen
    ]
  )

  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    editable: !disabled,
    content: initialContent,
    contentType: 'markdown',
    editorProps,
    onCreate: ({ editor: nextEditor }) => {
      editorRef.current = nextEditor
      normalizeSoftBreaks(nextEditor)
      lastSyncedMarkdownRef.current = value
      if (autoFocus) {
        requestAnimationFrame(() => nextEditor.commands.focus('end'))
      }
    },
    onFocus: () => mirrorMarkdownEditorFocus(true),
    onBlur: () => mirrorMarkdownEditorFocus(false),
    onDestroy: () => {
      editorRef.current = null
      // A composer unmounted while focused must not leave main skipping Mod+B/K app-wide.
      if (mirroredMarkdownFocusRef.current) {
        mirrorMarkdownEditorFocus(false)
      }
    },
    onUpdate: ({ editor: nextEditor }) => {
      if (applyingExternalValueRef.current) {
        return
      }
      const markdown = nextEditor.getMarkdown()
      lastSyncedMarkdownRef.current = markdown
      onChangeRef.current(markdown)
    },
    onSelectionUpdate: () => {
      if (isEditingLinkRef.current) {
        setIsEditingLink(false)
        setLinkBubble(null)
      }
    }
  })
  const {
    handleLinkSave,
    handleLinkRemove,
    handleLinkEditCancel,
    cancelHoverBubble,
    onBubblePointerEnter,
    onBubblePointerLeave
  } = useLinkBubble(editor, rootRef, linkBubble, isEditingLink, setLinkBubble, setIsEditingLink)
  useEffect(() => {
    cancelHoverBubbleRef.current = cancelHoverBubble
  }, [cancelHoverBubble])
  useRichMarkdownSpellcheckAttribute(editor, richMarkdownSpellcheckEnabled)

  useEffect(() => {
    if (!editor) {
      return
    }
    editorRef.current = editor
    editor.setEditable(!disabled, false)
  }, [disabled, editor])

  useEffect(() => {
    if (!editor) {
      return
    }
    // Reset on the parent’s post-submit empty value so a successfully posted draft cannot linger.
    if (!value.trim()) {
      if (editor.getMarkdown().trim()) {
        applyingExternalValueRef.current = true
        try {
          editor.commands.clearContent(true)
          normalizeSoftBreaks(editor)
          lastSyncedMarkdownRef.current = ''
        } finally {
          applyingExternalValueRef.current = false
        }
      } else {
        lastSyncedMarkdownRef.current = ''
      }
      return
    }
    if (value === lastSyncedMarkdownRef.current || value === editor.getMarkdown()) {
      lastSyncedMarkdownRef.current = value
      return
    }
    applyingExternalValueRef.current = true
    try {
      editor.commands.setContent(encodeRawMarkdownHtmlForRichEditor(value, codec), {
        contentType: 'markdown',
        emitUpdate: false
      })
      normalizeSoftBreaks(editor)
      lastSyncedMarkdownRef.current = value
    } finally {
      applyingExternalValueRef.current = false
    }
  }, [codec, editor, value])

  const toolbar = (
    <RichMarkdownToolbar
      editor={editor}
      onToggleLink={openLinkEditor}
      onImagePick={openImagePicker}
    />
  )

  const imageInputRow = imageInputOpen ? (
    <GitHubMarkdownImageInput
      imageUrl={imageUrl}
      imageInputRef={imageInputRef}
      setImageUrl={setImageUrl}
      setImageInputOpen={setImageInputOpen}
      insertImageUrl={insertImageUrl}
      disabled={disabled}
    />
  ) : null
  const editorPane = <GitHubMarkdownComposerEditorPane disabled={disabled} editor={editor} />
  const previewPane = (
    <GitHubMarkdownComposerPreviewPane
      value={value}
      minHeightClassName={minHeightClassName}
      previewGithubRepo={previewGithubRepo}
    />
  )
  const attachmentFooter = isTabbed ? (
    <button
      type="button"
      className="github-markdown-composer-attachment"
      disabled={disabled}
      onClick={openImagePicker}
    >
      <Paperclip className="size-3.5 shrink-0" />
      <span>
        {t(
          'auto.components.github.GitHubMarkdownComposer.b7e4a1c902',
          'Paste, drop, or click to add files'
        )}
      </span>
    </button>
  ) : null
  return (
    <div
      ref={images.attachDrop}
      className={cn(
        GITHUB_MARKDOWN_COMPOSER_FRAME_CLASS_NAME,
        isTabbed && 'github-markdown-composer-tabbed',
        disabled && 'opacity-60',
        className
      )}
    >
      {isTabbed ? (
        <GitHubMarkdownComposerTabbar activeTab={activeTab} onTabChange={setActiveTab}>
          {toolbar}
        </GitHubMarkdownComposerTabbar>
      ) : (
        toolbar
      )}
      {imageInputRow}
      {isTabbed ? (activeTab === 'write' ? editorPane : previewPane) : editorPane}
      {attachmentFooter}
      {linkBubble ? (
        <RichMarkdownLinkBubble
          anchorElement={rootRef.current}
          linkBubble={linkBubble}
          isEditing={isEditingLink}
          readOnly={disabled}
          onDismiss={() => {
            cancelHoverBubble()
            setLinkBubble(null)
            setIsEditingLink(false)
          }}
          onSave={handleLinkSave}
          onRemove={handleLinkRemove}
          onEditStart={() => {
            cancelHoverBubble()
            setIsEditingLink(true)
          }}
          onEditCancel={handleLinkEditCancel}
          onPointerEnter={onBubblePointerEnter}
          onPointerLeave={onBubblePointerLeave}
          portalToDocument
        />
      ) : null}
    </div>
  )
}
