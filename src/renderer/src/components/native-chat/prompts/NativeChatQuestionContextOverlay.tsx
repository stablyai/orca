import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import {
  renderNativeChatQuestion,
  type NativeChatQuestionCardLook
} from './NativeChatQuestionCardParts'

const VIEW_KEYS = ['past', 'peek', 'canPeek', 'maxCopyH'] as const
type Sel = [number, number, 'forward' | 'backward' | 'none']
type Draft = { scrollTop: number; fromTextarea: boolean; sel: Sel | null }
type CardInput = {
  prompt: AskPrompt
  stepIndex: number
  look?: NativeChatQuestionCardLook
  onBack: (visible: boolean) => void
}
const INIT_VIEW = { past: false, peek: false, canPeek: true, maxCopyH: 90 }
type View = typeof INIT_VIEW
type Meta = { sz: number[]; view: View; draft: Draft | null; after: (() => void) | null }
const focusEl = (el: HTMLElement | null | undefined): void => el?.focus({ preventScroll: true })
const readSel = (t: HTMLTextAreaElement): Sel => [
  t.selectionStart,
  t.selectionEnd,
  t.selectionDirection
]

export const questionHeaderScrollThreshold = (h: number): number =>
  Math.max(0, h - Math.min(36, h * 0.6))

export const questionContextMaxCopyHeight = (srH: number): number =>
  Math.max(36, Math.floor(Math.min(90, srH - 82) / 18) * 18)

const activeCardField = (sr: HTMLElement | null): HTMLTextAreaElement | null => {
  const el = document.activeElement
  return el instanceof HTMLTextAreaElement &&
    el.hasAttribute('data-native-chat-answer-field') &&
    sr?.closest('[data-native-chat-question-card]')?.contains(el)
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
  const fit = tr.top >= srr.top + overlayH + 6 && tr.bottom <= srr.bottom - 6
  if (tr.height <= 0 || srr.height <= 0 || fit) {
    return 'ok'
  }
  const pos = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd
  const cs = getComputedStyle(ta)
  const [mirror, marker] = [document.createElement('div'), document.createElement('span')]
  mirror.style.cssText = `position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;white-space:pre-wrap;overflow-wrap:break-word;width:${ta.clientWidth || tr.width}px;box-sizing:${cs.boxSizing};font:${cs.font};font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight};line-height:${cs.lineHeight};padding:${cs.padding};border:${cs.border};word-break:${cs.wordBreak};direction:${cs.direction}`
  marker.textContent = ta.value.slice(pos, pos + 1) || '\u200b'
  mirror.append(ta.value.slice(0, pos), marker)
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

function restoreSavedDraft(
  sr: HTMLElement,
  saved: Draft,
  fallback: HTMLElement | null,
  reframe: (ta: HTMLTextAreaElement) => void
): void {
  const cardEl = sr.closest<HTMLElement>('[data-native-chat-question-card]')
  const ta = saved.fromTextarea
    ? (activeCardField(sr) ??
      cardEl?.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]'))
    : null
  if (!ta) {
    focusEl(fallback ?? cardEl)
    return
  }
  focusEl(ta)
  if (saved.sel) {
    ta.setSelectionRange(...saved.sel)
  }
  reframe(ta)
}

function QuestionOverlayBar({
  overlayRef,
  triggerRef,
  card,
  view,
  onToggle
}: {
  overlayRef: RefObject<HTMLDivElement | null>
  triggerRef: RefObject<HTMLButtonElement | null>
  card: CardInput
  view: View
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const q = card.prompt.questions[card.stepIndex]?.question ?? ''
  const [step, total] = [card.stepIndex + 1, card.prompt.questions.length]
  const stepEl = total > 1 && (
    <span
      dir="ltr"
      aria-label={t('components.native-chat.question.stepOf', '{{value0}} of {{value1}}', {
        value0: step,
        value1: total
      })}
      className={`shrink-0 text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums ${view.peek ? 'mt-0.5' : ''}`}
    >
      {`${step} / ${total}`}
    </span>
  )
  const keepFocus = (e: React.MouseEvent): void => e.preventDefault()
  return (
    <div
      ref={overlayRef}
      data-native-chat-question-context-overlay={view.peek ? 'expanded' : 'compact'}
      className="absolute inset-x-0 top-0 z-[2] bg-chat-canvas bg-[linear-gradient(var(--chat-composer-surface),var(--chat-composer-surface))] shadow-xs"
    >
      {view.peek ? (
        <div className="flex items-start gap-2 px-4 py-2">
          {stepEl}
          <div
            style={{ maxHeight: `${view.maxCopyH}px` }}
            className="scrollbar-sleek min-w-0 flex-1 overflow-y-auto overscroll-contain text-xs leading-4.5 text-foreground [&_p]:my-0 [&_.native-chat-p+p]:mt-1.5"
          >
            {renderNativeChatQuestion(q, card.look?.renderQuestion)}
          </div>
          <button
            ref={triggerRef}
            type="button"
            aria-expanded
            onMouseDown={keepFocus}
            onClick={onToggle}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {t('components.native-chat.question.less', 'Less')}
          </button>
        </div>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={false}
          onMouseDown={keepFocus}
          onClick={onToggle}
          className="flex min-h-[34px] w-full items-center gap-2 px-4 py-1.5 text-left transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          {stepEl}
          <span dir="auto" className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {q.replace(/\s+/g, ' ').trim()}
          </span>
          <span className="shrink-0 text-xs font-medium text-muted-foreground">
            {view.canPeek
              ? t('components.native-chat.question.full', 'Full')
              : t('components.native-chat.question.question', 'Question')}
          </span>
        </button>
      )}
    </div>
  )
}

export function QuestionContextOverlay({
  card,
  scrollRef,
  headerRef,
  actionsRef
}: {
  card: CardInput
  scrollRef: RefObject<HTMLDivElement | null>
  headerRef: RefObject<HTMLDivElement | null>
  actionsRef: RefObject<{ escape: () => boolean; returnToDraft: () => void } | null>
}): React.JSX.Element | null {
  const overlayRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const metaRef = useRef<Meta>({ sz: [0, 0, 0, 0], view: INIT_VIEW, draft: null, after: null })
  const [view, setView] = useState<View>(INIT_VIEW)
  const commit = (next: Partial<View>): void => {
    const cur = metaRef.current.view
    if (!VIEW_KEYS.some((k) => next[k] !== undefined && next[k] !== cur[k])) {
      return
    }
    setView((metaRef.current.view = { ...cur, ...next }))
  }
  const jumpToHeader = (sr: HTMLElement, fromTextarea: boolean, sel: Sel | null): void => {
    metaRef.current.draft = { scrollTop: sr.scrollTop, fromTextarea, sel }
    sr.scrollTop = 0
    commit({ past: false, peek: false })
    card.onBack(true)
  }
  const applyReframe = (sr: HTMLElement, ta: HTMLTextAreaElement | null, allow: boolean): void => {
    const h = overlayRef.current?.offsetHeight ?? 0
    if (!ta || !sr.contains(ta) || h <= 0) {
      return
    }
    const res = reframeCaret(ta, sr, h, metaRef.current.sz[0], allow)
    if (res === 'reveal') {
      sr.scrollTop = 0
      commit({ past: false, peek: false })
    } else if (res === 'fallback') {
      jumpToHeader(sr, true, readSel(ta))
    }
  }
  const returnToDraft = useEffectEvent(() => {
    const [sr, m] = [scrollRef.current, metaRef.current]
    const saved = m.draft
    if (!sr || !saved) {
      return
    }
    m.draft = null
    sr.scrollTop = saved.scrollTop
    const nextPast = saved.scrollTop > m.sz[0]
    const run = () =>
      restoreSavedDraft(sr, saved, nextPast ? triggerRef.current : null, (ta) =>
        applyReframe(sr, ta, false)
      )
    card.onBack(false)
    if (nextPast) {
      m.after = run
      commit({ past: true })
    } else {
      run()
    }
  })
  const togglePeek = (): void => {
    const [sr, m] = [scrollRef.current, metaRef.current]
    if (!sr) {
      return
    }
    const ta = activeCardField(sr)
    if (m.view.peek) {
      if (!ta && overlayRef.current?.contains(document.activeElement)) {
        m.after = () => focusEl(triggerRef.current)
      }
      commit({ peek: false })
    } else if (!m.view.canPeek) {
      jumpToHeader(sr, Boolean(ta), ta ? readSel(ta) : null)
    } else {
      m.after = () =>
        ta ? applyReframe(sr, activeCardField(sr), true) : focusEl(triggerRef.current)
      commit({ peek: true })
    }
  }
  const syncPast = useEffectEvent(() => {
    const [sr, m] = [scrollRef.current, metaRef.current]
    if (!sr) {
      return
    }
    const past = sr.scrollTop > m.sz[0]
    if (past && m.draft) {
      m.draft = null
      card.onBack(false)
    }
    if (past !== m.view.past) {
      commit({ past, peek: past && m.view.peek })
    }
  })
  const syncGeometry = useEffectEvent(() => {
    const [sr, hh, m] = [scrollRef.current, headerRef.current?.offsetHeight ?? 0, metaRef.current]
    if (!sr || sr.clientWidth <= 0 || sr.clientHeight <= 0 || hh <= 0) {
      return
    }
    const [, prevW, prevH, prevCap] = m.sz
    const [nextTh, srW, srH] = [questionHeaderScrollThreshold(hh), sr.clientWidth, sr.clientHeight]
    const [canPeek, maxCopyH] = [srH >= 148, questionContextMaxCopyHeight(srH)]
    const threatened =
      (prevH > 0 && srH < prevH) ||
      (prevW > 0 && srW !== prevW) ||
      (m.view.peek && prevCap > 0 && maxCopyH > prevCap)
    const nextPast = sr.scrollTop > nextTh
    const nextPeek = canPeek && nextPast && m.view.peek
    const changing =
      nextPast !== m.view.past || nextPeek !== m.view.peek || (nextPeek && maxCopyH !== prevCap)
    m.sz = [nextTh, srW, srH, maxCopyH]
    if (nextPast && m.draft) {
      m.draft = null
      card.onBack(false)
    }
    commit({ past: nextPast, peek: nextPeek, canPeek, maxCopyH })
    if (nextPast && threatened) {
      if (changing) {
        m.after = () => applyReframe(sr, activeCardField(sr), m.view.peek)
      } else {
        applyReframe(sr, activeCardField(sr), nextPeek)
      }
    }
  })
  const onEscape = useEffectEvent((): boolean => {
    const fn = metaRef.current.view.peek ? togglePeek : metaRef.current.draft ? returnToDraft : null
    fn?.()
    return Boolean(fn)
  })
  const resetOnStep = useEffectEvent(() => {
    const [sr, hh, m] = [scrollRef.current, headerRef.current?.offsetHeight ?? 0, metaRef.current]
    m.draft = m.after = null
    if (sr) {
      sr.scrollTop = 0
    }
    m.sz[0] = hh ? questionHeaderScrollThreshold(hh) : m.sz[0]
    commit({ past: false, peek: false })
    card.onBack(false)
  })
  useLayoutEffect(() => resetOnStep(), [card.stepIndex])
  useLayoutEffect(() => {
    actionsRef.current = { escape: onEscape, returnToDraft }
    const [sr, hdr] = [scrollRef.current, headerRef.current]
    const obs =
      sr && hdr && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncGeometry) : null
    if (sr && hdr) {
      syncGeometry()
      sr.addEventListener('scroll', syncPast, { passive: true })
      obs?.observe(hdr)
      obs?.observe(sr)
    }
    return () => {
      actionsRef.current = null
      obs?.disconnect()
      sr?.removeEventListener('scroll', syncPast)
      if (sr) {
        sr.style.scrollPaddingTop = ''
      }
    }
  }, [actionsRef, headerRef, scrollRef])
  useLayoutEffect(() => {
    const [sr, el, run] = [scrollRef.current, overlayRef.current, metaRef.current.after]
    if (sr) {
      sr.style.scrollPaddingTop = view.past && el?.offsetHeight ? `${el.offsetHeight + 6}px` : ''
    }
    if (run) {
      metaRef.current.after = null
      run()
    }
  }, [scrollRef, view])
  return view.past ? (
    <QuestionOverlayBar
      overlayRef={overlayRef}
      triggerRef={triggerRef}
      card={card}
      view={view}
      onToggle={togglePeek}
    />
  ) : null
}
