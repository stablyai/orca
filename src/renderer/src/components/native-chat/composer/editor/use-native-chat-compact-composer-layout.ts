import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  computeSingleLineMaxHeightPx,
  INITIAL_COMPACT_COMPOSER_STATE,
  readScopedInlineChromeWidth,
  resolveEditorContentHeightPx,
  resolveNativeChatCompactComposerState,
  writeScopedInlineChromeWidth,
  type NativeChatCompactComposerMeasurements,
  type NativeChatCompactComposerMode,
  type NativeChatCompactComposerState,
  type ScopedInlineChromeWidth
} from '#shared/native-chat/input/composer/native-chat-compact-composer-layout'
import { nativeChatUsesCompactComposer } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import { useNativeChatReplyTarget } from '@/store/native-chat/replies/native-chat-reply-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const NO_MEASUREMENTS: NativeChatCompactComposerMeasurements = {
  containerWidthPx: null,
  inlineChromeWidthPx: null,
  contentHeightPx: null,
  scrollHeightPx: null,
  singleLineMaxHeightPx: null,
  singleLineContentWidthPx: null,
  maxHeightPx: null
}

type StoredCompactLayout = {
  readonly scopeKey: string
  readonly composing: boolean
  readonly state: NativeChatCompactComposerState
}

function sameCompactState(
  left: NativeChatCompactComposerState,
  right: NativeChatCompactComposerState
): boolean {
  return (
    left.mode === right.mode &&
    left.wrapLatched === right.wrapLatched &&
    left.inlineAvailableWidthPx === right.inlineAvailableWidthPx &&
    left.scrollsInternally === right.scrollsInternally
  )
}

function measureEditorChildrenSpanHeightPx(editorEl: HTMLElement): number | null {
  const { firstElementChild, lastElementChild } = editorEl
  if (!firstElementChild || !lastElementChild) {
    return null
  }
  const firstRect = firstElementChild.getBoundingClientRect()
  const lastRect = lastElementChild.getBoundingClientRect()
  const span = lastRect.bottom - firstRect.top
  return Number.isFinite(span) && span > 0 ? span : null
}

function measureSingleLineContentWidthPx(
  editorEl: HTMLElement,
  style: CSSStyleDeclaration
): number | null {
  const paragraphs = editorEl.querySelectorAll('p')
  if (paragraphs.length === 0) {
    return 0
  }
  if (paragraphs.length > 1) {
    return null
  }
  const [paragraph] = paragraphs
  if (
    paragraph.classList.contains('is-editor-empty') ||
    (!paragraph.textContent && paragraph.querySelector('[contenteditable="false"]') === null)
  ) {
    return 0
  }
  const range = editorEl.ownerDocument.createRange()
  range.selectNodeContents(paragraph)
  const contentWidth = range.getBoundingClientRect().width
  const paddingX =
    (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
  return contentWidth > 0 ? contentWidth + paddingX : 0
}

function measureCompactComposerDom(
  bodyEl: HTMLElement,
  editorSlotEl: HTMLElement,
  currentMode: NativeChatCompactComposerMode,
  scopedChromeWidthPx: number | null
): {
  readonly measurements: NativeChatCompactComposerMeasurements
  readonly newlyMeasuredChromeWidthPx: number | null
} {
  const editorEl = editorSlotEl.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')
  const containerWidthPx = bodyEl.clientWidth > 0 ? bodyEl.clientWidth : null
  let newlyMeasuredChromeWidthPx: number | null = null
  if (currentMode === 'compact' && containerWidthPx !== null) {
    const slotWidth = editorSlotEl.getBoundingClientRect().width
    if (slotWidth > 0 && slotWidth <= containerWidthPx) {
      newlyMeasuredChromeWidthPx = Math.max(0, containerWidthPx - slotWidth)
    }
  }
  const inlineChromeWidthPx = newlyMeasuredChromeWidthPx ?? scopedChromeWidthPx
  if (!editorEl) {
    return {
      measurements: {
        ...NO_MEASUREMENTS,
        containerWidthPx,
        inlineChromeWidthPx
      },
      newlyMeasuredChromeWidthPx
    }
  }
  const style = getComputedStyle(editorEl)
  const fontSize = Number.parseFloat(style.fontSize) || 13
  const parsedLineHeight = Number.parseFloat(style.lineHeight)
  const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : fontSize * 1.5
  const paddingY =
    (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
  const singleLineMaxHeightPx = computeSingleLineMaxHeightPx(lineHeight, paddingY)
  const parsedMinHeight = Number.parseFloat(style.minHeight)
  const minHeightPx =
    Number.isFinite(parsedMinHeight) && parsedMinHeight > 0 ? parsedMinHeight : null
  const contentHeightPx = resolveEditorContentHeightPx({
    childrenSpanHeightPx: measureEditorChildrenSpanHeightPx(editorEl),
    verticalPaddingPx: paddingY,
    offsetHeightPx: editorEl.offsetHeight,
    scrollHeightPx: editorEl.scrollHeight,
    minHeightPx
  })
  const singleLineContentWidthPx =
    contentHeightPx !== null && contentHeightPx > singleLineMaxHeightPx
      ? null
      : measureSingleLineContentWidthPx(editorEl, style)
  const parsedMaxHeight = Number.parseFloat(style.maxHeight)
  const maxHeightPx =
    Number.isFinite(parsedMaxHeight) && parsedMaxHeight > 0 ? parsedMaxHeight : null

  return {
    measurements: {
      containerWidthPx,
      inlineChromeWidthPx,
      contentHeightPx,
      scrollHeightPx: editorEl.scrollHeight > 0 ? editorEl.scrollHeight : null,
      singleLineMaxHeightPx,
      singleLineContentWidthPx,
      maxHeightPx
    },
    newlyMeasuredChromeWidthPx
  }
}

type UseNativeChatCompactComposerLayoutArgs = {
  readonly draftScopeKey: string
  readonly isDockedChat: boolean
  readonly launch: boolean
  readonly oneRow: boolean
  readonly editSession: boolean
  readonly draft: string
  readonly isComposing: () => boolean
  readonly imageCount: number
  readonly hasDropSlot: boolean
  readonly isDictating: boolean
  readonly hasGoalMode: boolean
  readonly hasHeaderHint: boolean
  readonly hasDraftNotSaved: boolean
}

type NativeChatCompactComposerLayoutResult = {
  readonly bindBody: (node: HTMLDivElement | null) => void
  readonly bindEditorSlot: (node: HTMLDivElement | null) => void
  readonly compactDataAttr: NativeChatCompactComposerMode | undefined
  readonly bodyClass: string | undefined
  readonly editorSlotClass: string
  readonly actionsSlotClass: string
  readonly editorLayoutClass: string
  readonly isCompactInline: boolean
}

function buildComposerLayoutClasses(
  mode: NativeChatCompactComposerMode,
  launch: boolean,
  oneRow: boolean,
  editSession: boolean,
  hasImages: boolean
): Omit<NativeChatCompactComposerLayoutResult, 'bindBody' | 'bindEditorSlot' | 'compactDataAttr'> {
  const isCompactInline = mode === 'compact'
  return {
    isCompactInline,
    bodyClass: oneRow
      ? 'flex items-start'
      : isCompactInline
        ? 'flex items-center gap-0.5'
        : undefined,
    editorSlotClass: oneRow
      ? 'group/suggestion relative min-w-0 flex-1'
      : isCompactInline
        ? 'group/suggestion relative order-2 min-w-0 flex-1'
        : 'group/suggestion relative',
    actionsSlotClass: oneRow
      ? 'shrink-0'
      : isCompactInline
        ? 'contents'
        : 'flex flex-wrap items-center gap-2 pt-0.5',
    editorLayoutClass: launch
      ? ''
      : nativeChatComposerEditorCompactClass(mode, editSession, hasImages)
  }
}

export function useNativeChatCompactComposerLayout({
  draftScopeKey,
  isDockedChat,
  launch,
  oneRow,
  editSession,
  draft,
  isComposing,
  imageCount,
  hasDropSlot,
  isDictating,
  hasGoalMode,
  hasHeaderHint,
  hasDraftNotSaved
}: UseNativeChatCompactComposerLayoutArgs): NativeChatCompactComposerLayoutResult {
  const settingEnabled = useAppStoreKey('settings', nativeChatUsesCompactComposer)
  const replyTarget = useNativeChatReplyTarget(draftScopeKey)
  const hasReplyQuote = replyTarget !== null
  const hasImages = imageCount > 0
  const hasAttachments = hasImages || hasDropSlot
  const enabled = settingEnabled && isDockedChat
  const bodyRef = useRef<HTMLDivElement>(null)
  const editorSlotRef = useRef<HTMLDivElement>(null)
  const lastChromeWidthRef = useRef<ScopedInlineChromeWidth | null>(null)
  const bindBody = useCallback((node: HTMLDivElement | null) => {
    bodyRef.current = node
    if (!node) {
      lastChromeWidthRef.current = null
    }
  }, [])
  const bindEditorSlot = useCallback((node: HTMLDivElement | null) => {
    editorSlotRef.current = node
    if (!node) {
      lastChromeWidthRef.current = null
    }
  }, [])
  const [stored, setStored] = useState<StoredCompactLayout>(() => ({
    scopeKey: draftScopeKey,
    composing: false,
    state: INITIAL_COMPACT_COMPOSER_STATE
  }))
  const previousForScope =
    stored.scopeKey === draftScopeKey ? stored.state : INITIAL_COMPACT_COMPOSER_STATE
  const composingForScope = stored.scopeKey === draftScopeKey ? stored.composing : false
  const derived = enabled
    ? resolveNativeChatCompactComposerState(previousForScope, {
        settingEnabled,
        isDockedChat,
        draft,
        isComposing: composingForScope,
        hasAttachments,
        hasReplyQuote,
        isDictating,
        hasGoalMode,
        hasHeaderHint,
        hasDraftNotSaved,
        measurements: NO_MEASUREMENTS
      })
    : INITIAL_COMPACT_COMPOSER_STATE
  const renderedMode = enabled ? derived.mode : 'standard'

  const syncLayout = useEffectEvent((composingOverride?: boolean) => {
    const composing = composingOverride ?? isComposing()
    if (!enabled) {
      lastChromeWidthRef.current = null
      setStored((current) =>
        current.scopeKey === draftScopeKey &&
        !current.composing &&
        sameCompactState(current.state, INITIAL_COMPACT_COMPOSER_STATE)
          ? current
          : { scopeKey: draftScopeKey, composing: false, state: INITIAL_COMPACT_COMPOSER_STATE }
      )
      return
    }
    const bodyEl = bodyRef.current
    const editorSlotEl = editorSlotRef.current
    if (!bodyEl || !editorSlotEl) {
      lastChromeWidthRef.current = null
      return
    }
    const scopedChromeWidthPx = readScopedInlineChromeWidth(
      lastChromeWidthRef.current,
      draftScopeKey
    )
    const { measurements, newlyMeasuredChromeWidthPx } = measureCompactComposerDom(
      bodyEl,
      editorSlotEl,
      renderedMode,
      scopedChromeWidthPx
    )
    lastChromeWidthRef.current = writeScopedInlineChromeWidth(
      lastChromeWidthRef.current,
      draftScopeKey,
      newlyMeasuredChromeWidthPx
    )
    setStored((current) => {
      const previous =
        current.scopeKey === draftScopeKey ? current.state : INITIAL_COMPACT_COMPOSER_STATE
      const next = resolveNativeChatCompactComposerState(previous, {
        settingEnabled,
        isDockedChat,
        draft,
        isComposing: composing,
        hasAttachments,
        hasReplyQuote,
        isDictating,
        hasGoalMode,
        hasHeaderHint,
        hasDraftNotSaved,
        measurements
      })
      if (
        current.scopeKey === draftScopeKey &&
        current.composing === composing &&
        sameCompactState(current.state, next)
      ) {
        return current
      }
      return { scopeKey: draftScopeKey, composing, state: next }
    })
  })

  useLayoutEffect(() => {
    syncLayout()
  }, [
    enabled,
    draftScopeKey,
    draft,
    hasAttachments,
    hasReplyQuote,
    isDictating,
    hasGoalMode,
    hasHeaderHint,
    hasDraftNotSaved
  ])

  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    const bodyEl = bodyRef.current
    const editorSlotEl = editorSlotRef.current
    if (!bodyEl || !editorSlotEl) {
      return
    }
    const stopResize = observeElementsResize([bodyEl, editorSlotEl], () => syncLayout())
    const onInput = (): void => syncLayout()
    const onCompositionStart = (): void => syncLayout(true)
    const onCompositionEnd = (): void => syncLayout(false)
    editorSlotEl.addEventListener('input', onInput)
    editorSlotEl.addEventListener('compositionstart', onCompositionStart)
    editorSlotEl.addEventListener('compositionend', onCompositionEnd)
    return () => {
      stopResize()
      editorSlotEl.removeEventListener('input', onInput)
      editorSlotEl.removeEventListener('compositionstart', onCompositionStart)
      editorSlotEl.removeEventListener('compositionend', onCompositionEnd)
    }
  }, [enabled])

  if (!enabled) {
    return {
      bindBody,
      bindEditorSlot,
      compactDataAttr: undefined,
      ...buildComposerLayoutClasses('standard', launch, oneRow, editSession, hasImages)
    }
  }
  return {
    bindBody,
    bindEditorSlot,
    compactDataAttr: derived.mode,
    ...buildComposerLayoutClasses(derived.mode, launch, oneRow, editSession, hasImages)
  }
}

function nativeChatComposerEditorCompactClass(
  compactMode: NativeChatCompactComposerMode,
  editSession: boolean,
  hasImages: boolean
): string {
  if (compactMode === 'compact') {
    return 'py-1.5 min-h-8 pointer-coarse:min-h-11 [&_p.is-editor-empty:only-child]:before:max-w-full [&_p.is-editor-empty:only-child]:before:truncate'
  }
  if (compactMode === 'expanded') {
    return 'py-1 min-h-8 pointer-coarse:min-h-11'
  }
  if (editSession) {
    return 'py-1 min-h-7 pointer-coarse:min-h-11'
  }
  if (hasImages) {
    return 'py-1 min-h-12 pointer-coarse:min-h-14'
  }
  // Unified sidebar only: taller at rest, yet a short pane still takes it back down to 3rem.
  return 'py-1 min-h-12 pointer-coarse:min-h-14 [[data-unified-sidebar]_&]:min-h-[min(4rem,max(3rem,calc(60cqh-var(--spacing)*25)))]'
}
