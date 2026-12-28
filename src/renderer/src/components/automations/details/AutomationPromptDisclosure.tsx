import React, { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { forceLayoutReflow } from '@/lib/overlay-interaction/force-layout-reflow'
import { useTranslate } from '@/i18n/use-translate'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS } from '../automation-page-parts'

const CLAMP_LINES = 8

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function AutomationPromptDisclosure({ prompt }: { prompt: string }): React.JSX.Element {
  const t = useTranslate()
  const contentId = useId()
  const expandedRef = useRef(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const clampedHeightRef = useRef<number | null>(null)
  const pendingFromHeightRef = useRef<number | null>(null)
  const [promptElement, setPromptElement] = useState<HTMLParagraphElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [collapsing, setCollapsing] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const { canCopy, copyText, status: copyStatus } = useClipboardTextCopyFeedback(prompt)
  const copyLabel =
    copyStatus === 'copied'
      ? t('auto.components.automations.AutomationPromptDisclosure.copied', 'Copied')
      : copyStatus === 'failed'
        ? t('auto.components.automations.AutomationPromptDisclosure.copyFailed', 'Copy failed')
        : t('auto.components.automations.AutomationPromptDisclosure.copyPrompt', 'Copy prompt')

  const measureOverflow = useCallback((element: HTMLParagraphElement) => {
    const nextOverflows = element.scrollHeight > element.clientHeight + 1
    if (element.clientHeight > 0) {
      clampedHeightRef.current = element.clientHeight
    }
    if (!nextOverflows && document.activeElement === toggleRef.current) {
      element.focus({ preventScroll: true })
    }
    setOverflows((current) => (current === nextOverflows ? current : nextOverflows))
  }, [])

  // Pre-paint measurement so "Show more" never pops in after first paint.
  useLayoutEffect(() => {
    if (!promptElement || expanded || collapsing) {
      return
    }

    const updateOverflow = () => {
      if (!expandedRef.current) {
        measureOverflow(promptElement)
      }
    }
    updateOverflow()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateOverflow)
      return () => window.removeEventListener('resize', updateOverflow)
    }

    const observer = new ResizeObserver(updateOverflow)
    observer.observe(promptElement)
    return () => observer.disconnect()
  }, [collapsing, expanded, measureOverflow, promptElement])

  useLayoutEffect(() => {
    const fromHeight = pendingFromHeightRef.current
    const body = bodyRef.current
    if (fromHeight === null || !body || !promptElement) {
      return
    }
    pendingFromHeightRef.current = null

    const lineHeight = Number.parseFloat(getComputedStyle(promptElement).lineHeight) || 22.75
    const fallbackClamped = Math.round(lineHeight * CLAMP_LINES)
    const toHeight = expanded
      ? promptElement.scrollHeight
      : (clampedHeightRef.current ?? fallbackClamped)

    if (
      prefersReducedMotion() ||
      fromHeight <= 0 ||
      toHeight <= 0 ||
      Math.abs(fromHeight - toHeight) < 1
    ) {
      body.style.height = ''
      body.style.transition = ''
      if (!expanded) {
        setCollapsing(false)
      }
      return
    }

    body.style.transition = 'none'
    body.style.height = `${fromHeight}px`
    // Commit starting height before transitioning to target height.
    forceLayoutReflow(body)
    body.style.transition = `height ${expanded ? '200ms' : '180ms'} ease-out`
    body.style.height = `${toHeight}px`

    const finish = (): void => {
      body.style.height = ''
      body.style.transition = ''
      if (!expanded) {
        setCollapsing(false)
      }
    }

    const onTransitionEnd = (event: TransitionEvent): void => {
      if (event.target === body && event.propertyName === 'height') {
        finish()
      }
    }
    body.addEventListener('transitionend', onTransitionEnd)
    const timer = window.setTimeout(finish, expanded ? 230 : 210)
    return () => {
      body.removeEventListener('transitionend', onTransitionEnd)
      window.clearTimeout(timer)
    }
  }, [expanded, promptElement])

  const toggleExpanded = (): void => {
    const nextExpanded = !expanded
    const currentHeight = bodyRef.current?.getBoundingClientRect().height ?? 0
    const willAnimate = currentHeight > 0 && !prefersReducedMotion()
    if (willAnimate) {
      pendingFromHeightRef.current = currentHeight
    }
    expandedRef.current = nextExpanded
    setCollapsing(!nextExpanded && willAnimate)
    setExpanded(nextExpanded)
  }

  return (
    <section className="min-w-0 rounded-lg border border-border/60">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 py-1.5 pr-2 pl-4">
        <h3 className={`text-muted-foreground ${AUTOMATION_EDITOR_SECTION_LABEL_CLASS}`}>
          {t('auto.components.automations.AutomationEditorDialog.058c23cb3f', 'Prompt')}
        </h3>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={copyLabel}
              disabled={!canCopy}
              onClick={() => void copyText()}
            >
              {copyStatus === 'copied' ? <Check /> : <Copy />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {copyLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="relative min-w-0 px-4 py-3">
        <div ref={bodyRef} className="overflow-hidden">
          <p
            ref={setPromptElement}
            id={contentId}
            tabIndex={-1}
            className={cn(
              'max-w-[80ch] select-text whitespace-pre-wrap text-sm leading-relaxed text-foreground [overflow-wrap:anywhere] focus-visible:outline-none',
              !expanded && !collapsing && 'line-clamp-8'
            )}
          >
            {prompt}
          </p>
        </div>
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-3 h-10 bg-gradient-to-t from-background to-transparent transition-opacity duration-150 motion-reduce:transition-none',
            overflows && !expanded ? 'opacity-100' : 'opacity-0'
          )}
          aria-hidden="true"
        />
      </div>
      {overflows || expanded ? (
        <div className="border-t border-border/60 px-2 py-1">
          <Button
            ref={toggleRef}
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={toggleExpanded}
          >
            {expanded
              ? t('auto.components.automations.AutomationPromptDisclosure.showLess', 'Show less')
              : t('auto.components.automations.AutomationPromptDisclosure.showMore', 'Show more')}
            <ChevronDown
              className={cn(
                'transition-transform motion-reduce:transition-none',
                expanded && 'rotate-180'
              )}
            />
          </Button>
        </div>
      ) : null}
    </section>
  )
}
