import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { MAX_REASONING_TRANSLATION_CHARS } from '../../../../../../shared/native-chat/reasoning-translation-limits'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatPacedMarkdown } from '../../markdown/NativeChatPacedMarkdown'

type TranslationState = { source: string; text: string }

/** Bound reasoning height so expanded streaming output cannot grow the transcript indefinitely. */
export function NativeChatReasoningBody({
  markdown,
  rowKey,
  streaming = false,
  savedRevision
}: {
  markdown: string
  /** The reasoning block's disclosure key, shared by its live line and finished row. */
  rowKey?: string
  /** The block is still arriving under the live activity line. */
  streaming?: boolean
  /** The reasoning row's saved journal revision, while it streams. */
  savedRevision?: number
}): React.JSX.Element {
  const t = useTranslate()
  const [translation, setTranslation] = useState<TranslationState | null>(null)
  const [translatedView, setTranslatedView] = useState(false)
  const [pending, setPending] = useState(false)
  const [failedSource, setFailedSource] = useState<string | null>(null)
  const requestId = useRef(0)
  const inFlight = useRef(false)

  const translate = window.api?.nativeChat?.translateReasoning
  const canTranslate =
    markdown.trim().length > 0 &&
    markdown.length <= MAX_REASONING_TRANSLATION_CHARS &&
    typeof translate === 'function'
  const hasCurrentTranslation = translation !== null && translation.source === markdown
  const showingTranslation = translatedView && translation !== null
  const failed = failedSource === markdown

  const requestTranslation = useCallback(
    async (source: string) => {
      if (
        inFlight.current ||
        !translate ||
        source.trim().length === 0 ||
        source.length > MAX_REASONING_TRANSLATION_CHARS
      ) {
        return
      }
      inFlight.current = true
      const currentId = ++requestId.current
      setPending(true)
      setFailedSource(null)
      try {
        const result = await translate({ text: source, targetLanguage: 'zh-Hans' })
        if (requestId.current !== currentId) {
          return
        }
        setTranslation({ source, text: result.text })
        setTranslatedView(true)
      } catch {
        if (requestId.current !== currentId) {
          return
        }
        setFailedSource(source)
        setTranslatedView(false)
      } finally {
        if (requestId.current === currentId) {
          inFlight.current = false
          setPending(false)
        }
      }
    },
    [translate]
  )

  useEffect(() => {
    if (!translatedView || pending || !canTranslate || hasCurrentTranslation || failed) {
      return
    }
    const source = markdown
    const timer = setTimeout(() => void requestTranslation(source), 500)
    return () => clearTimeout(timer)
  }, [
    canTranslate,
    failed,
    hasCurrentTranslation,
    markdown,
    pending,
    requestTranslation,
    translatedView
  ])

  const toggleView = useCallback(() => {
    if (showingTranslation) {
      requestId.current += 1
      inFlight.current = false
      setPending(false)
      setTranslatedView(false)
      return
    }
    if (hasCurrentTranslation) {
      setTranslatedView(true)
      return
    }
    void requestTranslation(markdown)
  }, [hasCurrentTranslation, markdown, requestTranslation, showingTranslation])

  const label = pending
    ? t('components.native-chat.translatingReasoning', 'Translating reasoning…')
    : showingTranslation
      ? t('components.native-chat.showReasoningOriginal', 'View original')
      : hasCurrentTranslation
        ? t('components.native-chat.showReasoningTranslation', 'View translation')
        : failed
          ? t('components.native-chat.retryTranslation', 'Retry translation')
          : t('components.native-chat.translateReasoning', 'Translate reasoning')
  const markdownProps = {
    variant: 'document' as const,
    className: 'text-sm',
    renderCodeBlock: NativeChatCodeBlock,
    linkifyFilePaths: true
  }
  const content = showingTranslation ? translation!.text : markdown
  return (
    <div
      data-native-chat-message-tone="faint"
      className="scrollbar-sleek mt-1 max-h-80 overflow-y-auto pl-5.5 text-chat-foreground-faint"
    >
      {canTranslate || showingTranslation || failed ? (
        <div className="mb-1 flex items-center gap-2 text-xs">
          <button
            type="button"
            disabled={pending}
            onClick={toggleView}
            className="rounded-md border border-border px-1.5 py-0.5 text-xs text-chat-foreground-faint transition-colors hover:bg-muted hover:text-chat-foreground disabled:opacity-60"
          >
            {label}
          </button>
          {canTranslate && !showingTranslation ? (
            <span>
              {t('components.native-chat.translationDisclosure', 'Sends this reasoning to Bing.')}
            </span>
          ) : null}
          {failed ? (
            <span role="status">
              {t('components.native-chat.translationFailed', 'Translation failed')}
            </span>
          ) : null}
        </div>
      ) : null}
      {/* Reasoning steps on the reveal clock, so a slow-to-draw block backs off as replies do; it
          stays mounted as it ends, keeping a reader's selection. */}
      {showingTranslation ? (
        <NativeChatMarkdown
          {...markdownProps}
          content={content}
          streaming={false}
          renderImages={false}
          linkPreviews={false}
          linkifyFilePaths={false}
        />
      ) : rowKey !== undefined ? (
        <NativeChatPacedMarkdown
          {...markdownProps}
          rowKey={rowKey}
          content={content}
          streaming={streaming}
          savedRevision={savedRevision}
        />
      ) : (
        <NativeChatMarkdown {...markdownProps} content={content} streaming={streaming} />
      )}
    </div>
  )
}
