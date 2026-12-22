import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { flushSync } from 'react-dom'
import type { Editor } from '@tiptap/core'
import { NodeViewContent, NodeViewWrapper } from '@tiptap/react'
import type { NodeViewProps } from '@tiptap/react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import MermaidBlock from '../../diagrams/MermaidBlock'
import { useMermaidDiagramExpand } from '../../diagrams/use-mermaid-diagram-expand'
import { DocumentMarkdownImageCarousel } from '../../document-images/MarkdownImageCarousel'
import { resolveDocumentCarouselSrc } from '../../document-images/markdown-image-carousel-export'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { toCodeClipboardText } from '@/lib/clipboard/clipboard-line-endings'
import { recomputeOn } from '@/lib/recompute-on'
import {
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel
} from '../../../../../../shared/markdown/markdown-carousel'
import {
  getRichMarkdownImageResolverContextVersion,
  readRichMarkdownImageResolverContext,
  subscribeRichMarkdownImageResolverContext
} from '../images/rich-markdown-image-context'
import {
  getCodeBlockLanguageLabel,
  getCodeBlockLanguages,
  isKnownCodeBlockLanguage
} from './rich-markdown-code-block-languages'
import {
  isMermaidCodeBlock,
  isMermaidSourceShown,
  mermaidSourceKey
} from './rich-markdown-mermaid-source'

const CAROUSEL_EDIT_DEBOUNCE_MS = 250

function RichMarkdownCarouselPreview({
  editor,
  source
}: {
  editor: Editor
  source: string
}): React.JSX.Element | null {
  const [debouncedSource, setDebouncedSource] = useState(source)
  useEffect(() => {
    if (source === debouncedSource) {
      return
    }
    // Debounce live edits so typing a path does not fire per-keystroke local/SSH image reads.
    const timer = window.setTimeout(() => setDebouncedSource(source), CAROUSEL_EDIT_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [debouncedSource, source])

  const images = useMemo(
    () => (debouncedSource ? parseMarkdownImageCarousel(debouncedSource) : null),
    [debouncedSource]
  )
  const subscribe = useCallback(
    (listener: () => void) => subscribeRichMarkdownImageResolverContext(editor, listener),
    [editor]
  )
  const version = useSyncExternalStore(subscribe, () =>
    getRichMarkdownImageResolverContextVersion(editor)
  )
  const imageContext = recomputeOn([version], () => readRichMarkdownImageResolverContext(editor))
  if (
    !images ||
    (!imageContext.filePath &&
      !images.every((image) => resolveDocumentCarouselSrc(image.src, imageContext) !== null))
  ) {
    return null
  }
  return (
    <div contentEditable={false} className="carousel-preview">
      <DocumentMarkdownImageCarousel images={images} imageContext={imageContext} className="my-0" />
    </div>
  )
}

export function RichMarkdownCodeBlock({
  editor,
  node,
  decorations,
  getPos,
  updateAttributes
}: NodeViewProps): React.JSX.Element {
  const t = useTranslate()
  const language = (node.attrs.language as string) || ''
  const [copied, setCopied] = useState(false)
  // ProseMirror mounts every node view; defer full language options so large documents avoid per-block DOM cost on each keystroke.
  const [languageListMounted, setLanguageListMounted] = useState(false)
  const copiedResetTimerRef = useRef<number | null>(null)
  // Clipboard IPC may settle after unmount; do not start an orphan reset timer.
  const isMountedRef = useRef(false)
  const expandMermaidDiagram = useMermaidDiagramExpand()

  const isMermaid = isMermaidCodeBlock(node)
  const mermaidSource = isMermaid ? node.textContent.trim() : ''
  const isCarousel = isMarkdownCarouselLanguage(language)

  const [diagramShown, setDiagramShown] = useState(false)
  const [sourceOpen, setSourceOpen] = useState(false)
  const sourceShown = isMermaidSourceShown(decorations)
  // Source that the caret or a review note opened stays open until it is folded by hand.
  if (sourceShown && !sourceOpen) {
    setSourceOpen(true)
  }
  const canFoldSource = mermaidSource !== '' && diagramShown
  const sourceFolded = canFoldSource && !sourceOpen

  const toggleSource = useCallback(() => {
    const fold = getPos()
    if (sourceShown && fold !== undefined) {
      editor.commands.setMeta(mermaidSourceKey, { fold })
    }
    setSourceOpen(!sourceOpen)
  }, [editor, getPos, sourceOpen, sourceShown])

  const clearCopiedResetTimer = useCallback((): void => {
    if (copiedResetTimerRef.current !== null) {
      window.clearTimeout(copiedResetTimerRef.current)
      copiedResetTimerRef.current = null
    }
  }, [])

  const setCopyButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      isMountedRef.current = node !== null
      if (node === null) {
        clearCopiedResetTimer()
      }
    },
    [clearCopiedResetTimer]
  )

  const mountLanguageList = useCallback(() => {
    if (languageListMounted) {
      return
    }
    // Populate before the native popup’s default action; React’s normal flush would arrive too late.
    flushSync(() => setLanguageListMounted(true))
  }, [languageListMounted])

  const onChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      updateAttributes({ language: e.target.value })
    },
    [updateAttributes]
  )

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      void window.api.ui
        .writeClipboardText(toCodeClipboardText(node.textContent))
        .then(() => {
          if (!isMountedRef.current) {
            return
          }
          clearCopiedResetTimer()
          setCopied(true)
          copiedResetTimerRef.current = window.setTimeout(() => {
            copiedResetTimerRef.current = null
            setCopied(false)
          }, 1500)
        })
        .catch(() => {
          // Clipboard permission failures must not disrupt editing.
        })
    },
    [clearCopiedResetTimer, node]
  )

  return (
    <NodeViewWrapper
      className={cn(
        'rich-markdown-code-block-wrapper',
        isMermaid && 'is-mermaid',
        sourceFolded && 'is-source-folded'
      )}
    >
      <select
        className="rich-markdown-code-block-lang"
        contentEditable={false}
        aria-label={t('components.native-chat.composer.codeLanguagePick', 'Code block language')}
        value={language}
        onChange={onChange}
        onMouseDown={mountLanguageList}
        onFocus={mountLanguageList}
      >
        {languageListMounted ? (
          getCodeBlockLanguages().map((lang) => (
            <option key={lang.value} value={lang.value}>
              {lang.label}
            </option>
          ))
        ) : (
          // Closed selects need only their selected option until the user requests the list.
          <option value={language}>{getCodeBlockLanguageLabel(language)}</option>
        )}
        {/* Preserve document languages absent from the built-in list. */}
        {languageListMounted && language && !isKnownCodeBlockLanguage(language) ? (
          <option key={language} value={language}>
            {language}
          </option>
        ) : null}
      </select>
      <button
        ref={setCopyButtonRef}
        type="button"
        className="code-block-copy-btn"
        contentEditable={false}
        onClick={handleCopy}
        aria-label={t('auto.components.editor.RichMarkdownCodeBlock.c72beafc0f', 'Copy code')}
        title={t('auto.components.editor.RichMarkdownCodeBlock.c72beafc0f', 'Copy code')}
      >
        {copied ? (
          <>
            <Check size={14} />
            <span className="code-block-copy-label">
              {t('auto.components.editor.RichMarkdownCodeBlock.232d9ed853', 'Copied')}
            </span>
          </>
        ) : (
          <Copy size={14} />
        )}
      </button>
      {canFoldSource && (
        <Button
          type="button"
          variant="ghost-muted"
          size="xs-tight"
          className="absolute top-1 left-3"
          contentEditable={false}
          data-orca-export-hide="true"
          aria-expanded={sourceOpen}
          onClick={toggleSource}
        >
          <ChevronRight className={cn(sourceOpen && 'rotate-90')} />
          {t('auto.components.editor.EditorViewToggle.4d6ccb7ba6', 'Source')}
        </Button>
      )}
      <NodeViewContent<'pre'> as="pre" aria-hidden={sourceFolded || undefined} />
      {/* Keep Mermaid and carousel source editable; the rendered view below is read-only output. */}
      {mermaidSource && (
        <div contentEditable={false} className="mermaid-preview">
          <MermaidBlock
            content={mermaidSource}
            onDiagramShownChange={setDiagramShown}
            onExpand={expandMermaidDiagram}
          />
        </div>
      )}
      {isCarousel && <RichMarkdownCarouselPreview editor={editor} source={node.textContent} />}
    </NodeViewWrapper>
  )
}
