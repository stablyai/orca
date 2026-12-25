import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import {
  renderNativeChatQuestion,
  type NativeChatQuestionCardLook
} from './NativeChatQuestionCardParts'

const VIEW_KEYS = ['past', 'peek', 'canPeek', 'maxCopyH'] as const
type Sel = { start: number; end: number; dir: 'forward' | 'backward' | 'none' }
type Draft = { scrollTop: number; fromTextarea: boolean; sel: Sel | null }
type CardInput = { prompt: AskPrompt; stepIndex: number; look?: NativeChatQuestionCardLook }
const INIT_VIEW = { past: false, peek: false, canPeek: true, maxCopyH: 90 }
type View = typeof INIT_VIEW
const focusEl = (el: HTMLElement | null | undefined): void => el?.focus({ preventScroll: true })
const readSel = (ta: HTMLTextAreaElement): Sel => ({
  start: ta.selectionStart ?? ta.value.length,
  end: ta.selectionEnd ?? ta.value.length,
  dir: ta.selectionDirection ?? 'none'
})

/** Scroll offset at which the in-flow header loses readable visibility and the sticky overlay takes over. */
export const questionHeaderScrollThreshold = (h: number): number =>
  Math.max(0, h - Math.min(36, h * 0.6))

/** Line-snapped max height for the expanded Full peek so at least ~3 editor lines stay visible. */
export const questionContextMaxCopyHeight = (srH: number): number =>
  Math.max(36, Math.floor(Math.min(90, srH - 82) / 18) * 18)

const activeScrollField = (sr: HTMLElement | null): HTMLTextAreaElement | null => {
  const el = document.activeElement
  return el instanceof HTMLTextAreaElement &&
    el.hasAttribute('data-native-chat-answer-field') &&
    sr?.contains(el)
    ? el
    : null
}

function reframeCaret(
  ta: HTMLTextAreaElement,
  sr: HTMLElement,
  overlayH: number,
  th: number,
  allowFallback: boolean
): 'ok' | 'reveal' | 'fallback' {
  const [tr, srr] = [ta.getBoundingClientRect(), sr.getBoundingClientRect()]
  const clear = tr.top >= srr.top + overlayH + 6 && tr.bottom <= srr.bottom - 6
  if (tr.height <= 0 || srr.height <= 0 || clear) {
    return 'ok'
  }
  const pos = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd
  const cs = getComputedStyle(ta)
  const [mirror, marker] = [document.createElement('div'), document.createElement('span')]
  mirror.style.cssText = `position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;white-space:pre-wrap;overflow-wrap:break-word;width:${ta.clientWidth || tr.width}px;box-sizing:${cs.boxSizing};font:${cs.font};font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight};line-height:${cs.lineHeight};padding:${cs.padding};border:${cs.border};word-break:${cs.wordBreak};direction:${cs.direction}`
  mirror.textContent = ta.value.slice(0, pos)
  marker.textContent = ta.value.slice(pos, pos + 1) || '\u200b'
  mirror.appendChild(marker)
  document.body.appendChild(mirror)
  let [caretTop, lineH] = [0, 20]
  try {
    caretTop = tr.top - srr.top + sr.scrollTop + marker.offsetTop
    lineH = marker.offsetHeight || Number.parseFloat(cs.lineHeight) || 20
  } finally {
    mirror.remove()
  }
  if (caretTop < sr.scrollTop + overlayH + 6) {
    const req = Math.max(0, caretTop - overlayH - 8)
    if (req <= th + 2) {
      return caretTop + lineH <= sr.clientHeight - 6 ? 'reveal' : allowFallback ? 'fallback' : 'ok'
    }
    sr.scrollTop = req
  } else if (caretTop + lineH > sr.scrollTop + sr.clientHeight - 6) {
    sr.scrollTop = Math.max(sr.scrollTop, caretTop + lineH - sr.clientHeight + 8)
  }
  return 'ok'
}

function QuestionOverlayBar(p: {
  overlayRef: RefObject<HTMLDivElement | null>
  triggerRef: RefObject<HTMLButtonElement | null>
  card: CardInput
  view: View
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { prompt, stepIndex, look } = p.card
  const q = prompt.questions[stepIndex]?.question ?? ''
  const total = prompt.questions.length
  const stepEl = total > 1 && (
    <span
      dir="ltr"
      aria-label={t('components.native-chat.question.stepOf', '{{value0}} of {{value1}}', {
        value0: stepIndex + 1,
        value1: total
      })}
      className={`shrink-0 text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums ${p.view.peek ? 'mt-0.5' : ''}`}
    >
      {`${stepIndex + 1} / ${total}`}
    </span>
  )
  const keepFocus = (e: React.MouseEvent): void => e.preventDefault()
  return (
    <div
      ref={p.overlayRef}
      data-native-chat-question-context-overlay={p.view.peek ? 'expanded' : 'compact'}
      className="absolute inset-x-0 top-0 z-[2] bg-chat-canvas bg-[linear-gradient(var(--chat-composer-surface),var(--chat-composer-surface))] shadow-xs"
    >
      {p.view.peek ? (
        <div className="flex items-start gap-2 px-4 py-2">
          {stepEl}
          <div
            style={{ maxHeight: `${p.view.maxCopyH}px` }}
            className="scrollbar-sleek min-w-0 flex-1 overflow-y-auto overscroll-contain text-xs leading-4.5 text-foreground [&_p]:my-0 [&_.native-chat-p+p]:mt-1.5"
          >
            {renderNativeChatQuestion(q, look?.renderQuestion)}
          </div>
          <button
            ref={p.triggerRef}
            type="button"
            aria-expanded
            onMouseDown={keepFocus}
            onClick={p.onToggle}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {t('components.native-chat.question.less', 'Less')}
          </button>
        </div>
      ) : (
        <button
          ref={p.triggerRef}
          type="button"
          aria-expanded={false}
          onMouseDown={keepFocus}
          onClick={p.onToggle}
          className="flex min-h-[34px] w-full items-center gap-2 px-4 py-1.5 text-left transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          {stepEl}
          <span dir="auto" className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {q.replace(/\s+/g, ' ').trim()}
          </span>
          <span className="shrink-0 text-xs font-medium text-muted-foreground">
            {p.view.canPeek
              ? t('components.native-chat.question.full', 'Full')
              : t('components.native-chat.question.question', 'Question')}
          </span>
        </button>
      )}
    </div>
  )
}

/** Sticky one-line question context when the in-flow header scrolls out of view, with a capped Full peek. */
export function QuestionContextOverlay(p: {
  card: CardInput
  refs: {
    scroll: RefObject<HTMLDivElement | null>
    header: RefObject<HTMLDivElement | null>
    actions: RefObject<{ escape: () => boolean; returnToDraft: () => void } | null>
  }
  onBack: (visible: boolean) => void
}): React.JSX.Element | null {
  const { scroll, header, actions } = p.refs
  const overlayRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const metaRef = useRef<{
    th: number
    cap: number
    peek: boolean
    draft: Draft | null
    after: (() => void) | null
  }>({ th: 0, cap: 0, peek: false, draft: null, after: null })
  const [view, setView] = useState<View>(INIT_VIEW)
  const patch = (next: Partial<View>): void => {
    if (next.peek !== undefined) {
      metaRef.current.peek = next.peek
    }
    setView((v) =>
      VIEW_KEYS.some((k) => next[k] !== undefined && next[k] !== v[k]) ? { ...v, ...next } : v
    )
  }
  const jumpToHeader = (sr: HTMLElement, fromTextarea: boolean, sel: Sel | null): void => {
    metaRef.current.draft = { scrollTop: sr.scrollTop, fromTextarea, sel }
    sr.scrollTop = 0
    patch({ past: false, peek: false })
    p.onBack(true)
  }
  const returnToDraft = useEffectEvent(() => {
    const [sr, m] = [scroll.current, metaRef.current]
    const saved = m.draft
    if (!sr || !saved) {
      return
    }
    m.draft = null
    sr.scrollTop = saved.scrollTop
    const nextPast = saved.scrollTop > m.th
    const run = () => {
      const ta = saved.fromTextarea
        ? (activeScrollField(sr) ??
          sr.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]'))
        : null
      if (!ta) {
        focusEl(
          nextPast
            ? triggerRef.current
            : sr.closest<HTMLElement>('[data-native-chat-question-card]')
        )
        return
      }
      focusEl(ta)
      if (saved.sel) {
        ta.setSelectionRange(saved.sel.start, saved.sel.end, saved.sel.dir)
      }
      const h = overlayRef.current?.offsetHeight ?? 0
      if (h > 0) {
        reframeCaret(ta, sr, h, m.th, false)
      }
    }
    p.onBack(false)
    if (nextPast) {
      m.after = run
      patch({ past: true })
    } else {
      run()
    }
  })
  const togglePeek = (): void => {
    const [sr, m] = [scroll.current, metaRef.current]
    if (!sr) {
      return
    }
    const ta = activeScrollField(sr)
    if (m.peek) {
      if (!ta && overlayRef.current?.contains(document.activeElement)) {
        m.after = () => focusEl(triggerRef.current)
      }
      patch({ peek: false })
    } else if (!view.canPeek) {
      jumpToHeader(sr, Boolean(ta), ta ? readSel(ta) : null)
    } else {
      m.after = () => {
        const h = overlayRef.current?.offsetHeight ?? 0
        const res = ta && h > 0 ? reframeCaret(ta, sr, h, m.th, true) : null
        if (res === 'reveal') {
          sr.scrollTop = 0
          patch({ past: false, peek: false })
        } else if (res === 'fallback' && ta) {
          jumpToHeader(sr, true, readSel(ta))
        } else if (!ta) {
          focusEl(triggerRef.current)
        }
      }
      patch({ peek: true })
    }
  }
  const syncPast = useEffectEvent(() => {
    const [sr, m] = [scroll.current, metaRef.current]
    if (!sr) {
      return
    }
    const past = sr.scrollTop > m.th
    if (past && m.draft) {
      m.draft = null
      p.onBack(false)
    }
    patch({ past, peek: past && m.peek })
  })
  const syncGeometry = useEffectEvent(() => {
    const [sr, hh, m] = [scroll.current, header.current?.offsetHeight ?? 0, metaRef.current]
    if (!sr || sr.clientWidth <= 0 || sr.clientHeight <= 0 || hh <= 0) {
      return
    }
    m.th = questionHeaderScrollThreshold(hh)
    const [canPeek, maxCopyH] = [
      sr.clientHeight >= 148,
      questionContextMaxCopyHeight(sr.clientHeight)
    ]
    // Keep active caret below a growing expanded peek in O(1) without allocating a mirror node.
    if (m.peek && m.cap > 0 && maxCopyH > m.cap && activeScrollField(sr)) {
      const nextTop = Math.max(0, sr.scrollTop - (maxCopyH - m.cap))
      sr.scrollTop = nextTop <= m.th + 2 ? 0 : nextTop
    }
    m.cap = maxCopyH
    patch({ canPeek, maxCopyH, peek: canPeek && m.peek })
    syncPast()
  })
  const onEscape = useEffectEvent((): boolean => {
    const fn = metaRef.current.peek ? togglePeek : metaRef.current.draft ? returnToDraft : null
    fn?.()
    return Boolean(fn)
  })
  const resetOnStep = useEffectEvent(() => {
    const [sr, hh, m] = [scroll.current, header.current?.offsetHeight ?? 0, metaRef.current]
    m.draft = m.after = null
    if (sr) {
      sr.scrollTop = 0
    }
    m.th = hh ? questionHeaderScrollThreshold(hh) : m.th
    patch({ past: false, peek: false })
    p.onBack(false)
  })
  useLayoutEffect(() => resetOnStep(), [p.card.stepIndex])
  useLayoutEffect(() => {
    actions.current = { escape: onEscape, returnToDraft }
    const [sr, hdr] = [scroll.current, header.current]
    const obs =
      sr && hdr && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncGeometry) : null
    if (sr && hdr) {
      syncGeometry()
      sr.addEventListener('scroll', syncPast, { passive: true })
      obs?.observe(hdr)
      obs?.observe(sr)
    }
    return () => {
      actions.current = null
      obs?.disconnect()
      sr?.removeEventListener('scroll', syncPast)
      if (sr) {
        sr.style.scrollPaddingTop = ''
      }
    }
  }, [actions, header, scroll])
  useLayoutEffect(() => {
    const [sr, el, run] = [scroll.current, overlayRef.current, metaRef.current.after]
    if (sr) {
      sr.style.scrollPaddingTop = view.past && el?.offsetHeight ? `${el.offsetHeight + 6}px` : ''
    }
    if (run) {
      metaRef.current.after = null
      run()
    }
  }, [scroll, view])
  return view.past ? (
    <QuestionOverlayBar
      overlayRef={overlayRef}
      triggerRef={triggerRef}
      card={p.card}
      view={view}
      onToggle={togglePeek}
    />
  ) : null
}
