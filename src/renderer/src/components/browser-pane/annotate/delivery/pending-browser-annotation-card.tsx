import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Copy,
  CornerDownLeft,
  MessageSquarePlus,
  Plus,
  Scissors,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NativeChatDictationButton } from '@/components/native-chat/composer/controls/NativeChatDictationButton'
import { useNativeChatDictation } from '@/components/native-chat/composer/editor/use-native-chat-dictation'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  getScreenSubmitModifierLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import type { BrowserDomNavDirection } from '../../../../../../shared/browser/element-grab/browser-dom-navigation'
import {
  GRAB_BUDGET,
  type BrowserAnnotationIntent,
  type BrowserGrabPayload
} from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { useTranslate } from '@/i18n/use-translate'
import {
  BROWSER_ANNOTATION_INTENT_OPTIONS,
  type BrowserOverlayAnchor
} from '../../describe-page/browser-annotation-geometry'
import { elementSelectionKey, selectedElementChipLabel } from '../grab/browser-multi-selection'
import { useBrowserAnnotationImages } from './use-browser-annotation-images'
import { BrowserAnnotationImageStrip } from './browser-annotation-image-strip'

export type BrowserAnnotationDraft = { comment: string; intent: BrowserAnnotationIntent }

// The dictation pill floats outside the card it dictates into. Radix reports a press only after its click, when the
// pill's Finish or Cancel button is already gone and no longer has the pill as a parent.
function keepOpenForDictationPill(event: Event): void {
  const target = event.target
  if (
    target instanceof Element &&
    (!target.isConnected || target.closest('[data-dictation-pill]'))
  ) {
    event.preventDefault()
  }
}

export function PendingBrowserAnnotationCard({
  payload,
  payloads,
  worktreeId,
  resolveAnchor,
  portalContainer,
  onAdd,
  onCancel,
  onRemoveElement,
  onPickMore,
  onCopyElements,
  onCutElements,
  onNavigateElement,
  initialDraft,
  onDraftChange,
  onEscape
}: {
  payload: BrowserGrabPayload
  /** All peer targets selected for this annotation (defaults to `[payload]`). */
  payloads?: readonly BrowserGrabPayload[]
  worktreeId: string
  /** Anchor for a card of the given measured height; null until the card has rendered once. */
  resolveAnchor: (cardHeight: number | null) => BrowserOverlayAnchor
  portalContainer: HTMLElement | null
  onAdd: (comment: string, intent: BrowserAnnotationIntent, imagePaths: string[]) => void
  onCancel: () => void
  onRemoveElement?: (index: number) => void
  onPickMore?: () => void
  onCopyElements?: () => void
  onCutElements?: () => void
  onNavigateElement?: (direction: BrowserDomNavDirection) => void
  /** A comment typed earlier for this element and closed without adding. */
  initialDraft?: BrowserAnnotationDraft
  onDraftChange?: (draft: BrowserAnnotationDraft) => void
  /** Asked first on Esc; true means an open surface above the card (the notes list) took it. */
  onEscape?: () => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const elements = payloads && payloads.length > 0 ? payloads : [payload]
  const isMultiTarget = elements.length > 1
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const [cardHeight, setCardHeight] = useState<number | null>(null)
  useEffect(() => {
    if (!card || typeof ResizeObserver === 'undefined') {
      return
    }
    // offsetHeight, not the bounding box: the open animation scales the card.
    const observer = new ResizeObserver(() => setCardHeight(card.offsetHeight || null))
    observer.observe(card)
    return () => observer.disconnect()
  }, [card])
  const anchor = resolveAnchor(cardHeight)
  const [comment, setComment] = useState(initialDraft?.comment ?? '')
  const [intent, setIntent] = useState<BrowserAnnotationIntent>(initialDraft?.intent ?? 'change')
  // Closing the card (Esc, outside click, Cancel) keeps what was typed for this element until the mode ends.
  useEffect(() => {
    onDraftChange?.({ comment, intent })
  }, [comment, intent, onDraftChange])
  const { images, imagePaths, saving, handlePaste, removeImage } =
    useBrowserAnnotationImages(worktreeId)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dictation = useNativeChatDictation(textareaRef, false)
  const trimmed = comment.trim()
  const canAdd = Boolean(trimmed) && !saving
  const submitModifierLabel = getScreenSubmitModifierLabel()
  // One Esc does one thing. The card's layer sees an Esc (document capture) before the textarea does (bubble), and
  // closing the notes list in between unregisters its interceptor, so without this the same key would close the
  // list and then the card.
  const handledEscapesRef = useRef(new WeakSet<Event>())
  const handleEscape = (nativeEvent: Event): void => {
    if (handledEscapesRef.current.has(nativeEvent)) {
      return
    }
    handledEscapesRef.current.add(nativeEvent)
    if (onEscape?.()) {
      return
    }
    onCancel()
  }

  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel()
        }
      }}
    >
      <PopoverAnchor asChild>
        <span
          className="pointer-events-none absolute size-px"
          style={{ left: anchor.x, top: anchor.y }}
        />
      </PopoverAnchor>
      <PopoverContent
        ref={setCard}
        side={anchor.side}
        align="center"
        sideOffset={10}
        collisionBoundary={portalContainer ?? undefined}
        collisionPadding={12}
        portalContainer={portalContainer}
        className="z-40 w-[22rem] max-w-[calc(var(--radix-popover-content-available-width)-1rem)] p-3 shadow-[0_10px_24px_rgba(0,0,0,0.18)]"
        aria-label={t(
          'auto.components.browser.pane.BrowserPane.b472c5fe03',
          'Add browser annotation'
        )}
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          // Esc during IME composition only ends the composition.
          if (event.isComposing || event.keyCode === 229) {
            return
          }
          handleEscape(event)
        }}
        onInteractOutside={keepOpenForDictationPill}
      >
        {/* Selected element chips + DOM hierarchy stepping & clipboard actions. */}
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {elements.map((item, index) => (
              <span
                key={elementSelectionKey(item)}
                title={item.target.selector}
                className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-2xs text-foreground"
              >
                {isMultiTarget ? (
                  <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-3xs font-semibold text-primary-foreground">
                    {index + 1}
                  </span>
                ) : null}
                <span className="shrink-0 font-mono text-3xs leading-none text-muted-foreground">
                  {item.target.tagName}
                </span>
                <span className="truncate font-medium">{selectedElementChipLabel(item)}</span>
                {isMultiTarget && onRemoveElement ? (
                  <button
                    type="button"
                    onClick={() => onRemoveElement(index)}
                    aria-label={t('browser.annotateSelection.remove', 'Remove element {{index}}', {
                      index: index + 1
                    })}
                    className="shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {onNavigateElement ? (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      onClick={() => onNavigateElement('up')}
                      aria-label={t('browser.annotateNav.parent', 'Select parent element')}
                    >
                      <ArrowUp className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {t('browser.annotateNav.parent', 'Select parent element')}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      onClick={() => onNavigateElement('down')}
                      aria-label={t('browser.annotateNav.child', 'Select child element')}
                    >
                      <ArrowDown className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {t('browser.annotateNav.child', 'Select child element')}
                  </TooltipContent>
                </Tooltip>
              </>
            ) : null}
            {onPickMore && elements.length < GRAB_BUDGET.maxSelectedElements ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    onClick={onPickMore}
                    aria-label={t('browser.annotateSelection.addMore', 'Add another element')}
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t('browser.annotateSelection.addMore', 'Add another element')}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {onCopyElements ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    onClick={onCopyElements}
                    aria-label={t('browser.annotateSelection.copy', 'Copy selected elements')}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t('browser.annotateSelection.copy', 'Copy selected elements')}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {onCutElements ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    onClick={onCutElements}
                    aria-label={t('browser.annotateSelection.cut', 'Cut selected elements')}
                  >
                    <Scissors className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t('browser.annotateSelection.cut', 'Cut selected elements')}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        </div>
        <Label htmlFor="browser-annotation-comment" className="sr-only">
          {t('auto.components.browser.pane.BrowserPane.d2a7092e6e', 'Annotation comment')}
        </Label>
        <ImeTextarea
          ref={textareaRef}
          id="browser-annotation-comment"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onPaste={handlePaste}
          placeholder={
            isMultiTarget
              ? t(
                  'browser.annotateSelection.multiPlaceholder',
                  'Describe what the agent should change across these {{count}} elements...',
                  { count: elements.length }
                )
              : t(
                  'auto.components.browser.pane.BrowserPane.532bac48c5',
                  'Describe what the agent should change here...'
                )
          }
          maxLength={GRAB_BUDGET.annotationCommentMaxLength}
          className="h-24 w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm outline-none ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          autoFocus
          onKeyDown={(event) => {
            // Esc during IME composition only ends the composition.
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault()
              event.stopPropagation()
              handleEscape(event.nativeEvent)
              return
            }
            if (isScreenSubmitShortcut(event)) {
              event.preventDefault()
              event.stopPropagation()
              if (canAdd) {
                onAdd(trimmed, intent, imagePaths)
              }
            }
          }}
        />
        <BrowserAnnotationImageStrip images={images} onRemove={removeImage} />
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={intent}
          onValueChange={(value) => {
            if (value) {
              setIntent(value as BrowserAnnotationIntent)
            }
          }}
          className="mt-2 h-8 w-full [&_[data-slot=toggle-group-item]]:h-8 [&_[data-slot=toggle-group-item]]:flex-1"
          aria-label={t('auto.components.browser.pane.BrowserPane.0cb3bd6221', 'Annotation intent')}
        >
          {BROWSER_ANNOTATION_INTENT_OPTIONS.map((option) => {
            const Icon = option.icon
            return (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                aria-label={option.label}
                className="gap-1.5 text-xs data-[state=on]:border-foreground/20 data-[state=on]:bg-foreground/10 data-[state=on]:text-foreground data-[state=on]:shadow-xs data-[state=on]:hover:bg-foreground/15 data-[state=on]:hover:text-foreground"
              >
                <Icon className="size-3.5" />
                <span>{option.label}</span>
              </ToggleGroupItem>
            )
          })}
        </ToggleGroup>
        <div className="mt-3 flex items-center justify-end gap-2">
          {dictation.dictationDisabled ? null : (
            <span className="mr-auto flex" {...keepFocusPressProps}>
              <NativeChatDictationButton
                compact
                disabled={false}
                isDictating={dictation.isDictating}
                isHoldMode={dictation.isDictationHoldMode}
                onToggle={() => {
                  // Words land only while the comment has focus, and a keyboard press focuses the mic.
                  textareaRef.current?.focus()
                  dictation.toggleDictation()
                }}
                onHoldStart={dictation.startHoldDictation}
                onHoldEnd={dictation.stopHoldDictation}
              />
            </span>
          )}
          <Button size="sm" variant="ghost" className="h-8" onClick={onCancel}>
            {t('auto.components.browser.pane.BrowserPane.fa6ea61de3', 'Cancel')}
          </Button>
          <Button
            size="sm"
            className="h-8 gap-1.5"
            disabled={!canAdd}
            onClick={() => onAdd(trimmed, intent, imagePaths)}
          >
            <MessageSquarePlus className="size-3.5" />
            {t('auto.components.browser.pane.BrowserPane.90d021f2ad', 'Add')}
            <span className="ml-1 inline-flex items-center gap-0.5 rounded border border-white/20 px-1.5 py-0.5 text-[10px] font-medium leading-none text-current/80">
              <span>{submitModifierLabel}</span>
              <CornerDownLeft className="size-3" />
            </span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
