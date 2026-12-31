import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Copy,
  Image as ImageIcon,
  Pencil,
  Trash2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import {
  getBrowserAnnotationPayloads,
  GRAB_BUDGET,
  type BrowserAnnotationIntent,
  type BrowserPageAnnotation
} from '#shared/browser/element-grab/browser-grab-types'
import { BROWSER_ANNOTATION_INTENT_OPTIONS } from '../describe-page/browser-annotation-geometry'
import { browserAnnotationCopyTooltip } from './delivery/BrowserAnnotationSendMenuContent'
import { BrowserAnnotationSendMenu } from './delivery/BrowserAnnotationSendMenu'
import { SendNotesSlot } from '@/components/editor/review-note-delivery/SendNotesButton'
import { useClearNotesConfirm } from '@/components/editor/review-note-delivery/notes-copy-clear'
import { browserAnnotationMatchesPageUrl } from './viewport/browser-annotation-page-url'
import { useBrowserAnnotationImages } from './delivery/use-browser-annotation-images'
import { BrowserAnnotationImageStrip } from './delivery/browser-annotation-image-strip'
import type { BrowserPageAnnotationTrayProps } from '../describe-page/browser-page-types'
import { isNoteInFlight } from '@/store/slices/diff-comments/notes-send-in-flight'
import { useAnnotationTrayReveal } from './use-annotation-tray-reveal'

export function BrowserPageAnnotationTray({
  revealSignal = 0,
  onDismiss,
  placement,
  browserAnnotations,
  currentUrl,
  annotationTraySendOpen,
  handleAnnotationTraySendOpenChange,
  worktreeId,
  activeGroupId,
  browserAnnotationsPrompt,
  includePageDetails,
  handleIncludePageDetailsChange,
  handleBrowserAnnotationsSentToAgent,
  handleBrowserAnnotationsHandedOff,
  canSendBrowserAnnotations,
  handleCopyBrowserAnnotations,
  browserAnnotationsCopied,
  createBrowserAnnotationsClearRequest,
  sendableAnnotationCount,
  handleDeleteBrowserAnnotation,
  handleUpdateBrowserAnnotation
}: BrowserPageAnnotationTrayProps): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  /** The note as it was when its edit began; Cancel goes back to it. */
  const [editedFrom, setEditedFrom] = useState<BrowserPageAnnotation | null>(null)
  const [editComment, setEditComment] = useState('')
  const editCommentRef = useRef<HTMLTextAreaElement>(null)
  const [editIntent, setEditIntent] = useState<BrowserAnnotationIntent>('change')
  const editImages = useBrowserAnnotationImages(worktreeId)
  const { expanded, setExpanded, headerRef } = useAnnotationTrayReveal(revealSignal)
  const clearConfirm = useClearNotesConfirm()
  const ToggleChevron = expanded ? ChevronDown : ChevronRight

  const editedAnnotation = browserAnnotations.find(({ id }) => id === editedFrom?.id)

  // Why: a delete or clear while a row is mid-edit must not leave edit state pointing at nothing.
  if (editedFrom && !editedAnnotation) {
    setEditedFrom(null)
    editImages.resetImages()
  }

  const handleStartEdit = (annotation: BrowserPageAnnotation): void => {
    setEditedFrom(annotation)
    setEditComment(annotation.comment)
    setEditIntent(annotation.intent)
    editImages.resetImages(annotation.imagePaths)
  }

  const closeEdit = (): void => {
    setEditedFrom(null)
    editImages.resetImages()
  }

  const handleCancelEdit = (): void => {
    // Words already on their way to an agent cannot be taken back.
    if (
      editedFrom &&
      editedAnnotation &&
      editedAnnotation.payload !== editedFrom.payload &&
      !isNoteInFlight(editedAnnotation.payload)
    ) {
      handleUpdateBrowserAnnotation(
        editedFrom.id,
        editedFrom.comment,
        editedFrom.intent,
        editedFrom.imagePaths ?? []
      )
    }
    closeEdit()
  }

  const hasUnsavedEdit =
    editedAnnotation !== undefined &&
    Boolean(editComment.trim()) &&
    (editComment.trim() !== editedAnnotation.comment ||
      editIntent !== editedAnnotation.intent ||
      editImages.imagePaths.join('\n') !== (editedAnnotation.imagePaths ?? []).join('\n'))
  const storeEdit = (): void => {
    if (editedAnnotation && hasUnsavedEdit) {
      handleUpdateBrowserAnnotation(
        editedAnnotation.id,
        editComment.trim(),
        editIntent,
        editImages.imagePaths
      )
    }
  }
  const canSaveEdit = Boolean(editComment.trim()) && !editImages.saving
  const handleSaveEdit = (): void => {
    if (!canSaveEdit) {
      return
    }
    storeEdit()
    closeEdit()
  }

  const editFormRef = useRef<HTMLDivElement>(null)
  // The form stays open: closing it would move the pressed control away before the mouse is released.
  const storeWhenMovingOn = useEffectEvent((event: Event) => {
    if (event.target instanceof Node && !editFormRef.current?.contains(event.target)) {
      storeEdit()
    }
  })
  useEffect(() => {
    if (!hasUnsavedEdit) {
      return
    }
    // Send takes its prompt on pointerdown, before focus moves; focusin covers the keyboard.
    const onMovingOn = (event: Event): void => storeWhenMovingOn(event)
    document.addEventListener('pointerdown', onMovingOn, true)
    document.addEventListener('focusin', onMovingOn)
    return () => {
      document.removeEventListener('pointerdown', onMovingOn, true)
      document.removeEventListener('focusin', onMovingOn)
    }
  }, [hasUnsavedEdit])
  // Another tool, tab or workspace takes the list away.
  useSaveOnClose(hasUnsavedEdit ? storeEdit : null)

  return (
    <div
      data-slot="browser-annotation-tray"
      onKeyDown={(event) => {
        // Opened from the palette's note count: Esc closes the list before it leaves the mode.
        if (
          event.key === 'Escape' &&
          onDismiss &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229
        ) {
          event.preventDefault()
          event.stopPropagation()
          onDismiss()
        }
      }}
      className="absolute right-3 bottom-3 z-30 flex max-h-[45%] w-[min(20rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-[0_10px_24px_rgba(0,0,0,0.18)]"
      style={placement}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              ref={headerRef}
              type="button"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded(!expanded)}
              className="flex min-h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <span className="truncate">
                {t('auto.components.right.sidebar.SourceControl.cc474e0b8c', 'Notes')}
              </span>
              <ToggleChevron className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {expanded
              ? t('browser.annotatePalette.collapseNotes', 'Collapse notes')
              : t('browser.annotatePalette.expandNotes', 'Expand notes')}
          </TooltipContent>
        </Tooltip>
        <SendNotesSlot className="justify-end">
          {/* In the annotate mode the palette's Send is the one Send. */}
          {onDismiss ? null : (
            <BrowserAnnotationSendMenu
              annotationCount={browserAnnotations.length}
              sendableCount={sendableAnnotationCount}
              open={annotationTraySendOpen}
              onOpenChange={handleAnnotationTraySendOpenChange}
              worktreeId={worktreeId}
              groupId={activeGroupId ?? worktreeId}
              prompt={browserAnnotationsPrompt}
              includePageDetails={includePageDetails}
              onIncludePageDetailsChange={handleIncludePageDetailsChange}
              onPromptDelivered={handleBrowserAnnotationsSentToAgent}
              onPromptHandedOff={handleBrowserAnnotationsHandedOff}
              canSendPrompt={canSendBrowserAnnotations}
              onCopy={handleCopyBrowserAnnotations}
              createClearRequest={createBrowserAnnotationsClearRequest}
            />
          )}
        </SendNotesSlot>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={handleCopyBrowserAnnotations}
              aria-label={browserAnnotationCopyTooltip(includePageDetails, t)}
            >
              {browserAnnotationsCopied ? (
                <CircleCheck className="size-3.5" />
              ) : (
                <Copy className="size-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {browserAnnotationCopyTooltip(includePageDetails, t)}
          </TooltipContent>
        </Tooltip>
        {/* The palette's Send menu has no Clear, so annotate mode keeps it here. */}
        {onDismiss ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => clearConfirm.requestClear(createBrowserAnnotationsClearRequest())}
                aria-label={t('browser.annotatePalette.clearNotes', 'Clear notes')}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('browser.annotatePalette.clearNotes', 'Clear notes')}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {clearConfirm.dialog}
      </div>
      {/* Why: stay mounted while collapsed so the list keeps its scroll position. */}
      <Collapse id={listId} open={expanded} keepMounted flexColumn className="min-h-0 flex-1">
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto border-t border-border p-1.5">
          {browserAnnotations.map((annotation, index) => {
            const isEditing = annotation.id === editedFrom?.id
            return (
              <div
                key={annotation.id}
                className="group flex gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent focus-within:bg-accent"
              >
                <div className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                  {index + 1}
                </div>
                {isEditing ? (
                  <div
                    ref={editFormRef}
                    className="min-w-0 flex-1"
                    data-slot="annotation-edit"
                    onKeyDown={(event) => {
                      // Why: useGrabMode's bail-out lets this reach any focused child; an image preview's portal only closes itself.
                      if (
                        event.key === 'Escape' &&
                        event.target instanceof Node &&
                        event.currentTarget.contains(event.target)
                      ) {
                        event.preventDefault()
                        event.stopPropagation()
                        handleCancelEdit()
                      }
                    }}
                  >
                    <ImeTextarea
                      ref={editCommentRef}
                      value={editComment}
                      onChange={(event) => setEditComment(event.target.value)}
                      onPaste={editImages.handlePaste}
                      maxLength={GRAB_BUDGET.annotationCommentMaxLength}
                      className="h-16 w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-xs outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring"
                      autoFocus
                      aria-label={t(
                        'auto.components.browser.pane.BrowserPane.d2a7092e6e',
                        'Annotation comment'
                      )}
                      onKeyDown={(event) => {
                        if (isScreenSubmitShortcut(event)) {
                          event.preventDefault()
                          event.stopPropagation()
                          handleSaveEdit()
                        }
                      }}
                    />
                    <BrowserAnnotationImageStrip
                      images={editImages.images}
                      onRemove={(id) => {
                        editImages.removeImage(id)
                        editCommentRef.current?.focus({ preventScroll: true })
                      }}
                    />
                    <ToggleGroup
                      type="single"
                      size="sm"
                      variant="outline"
                      value={editIntent}
                      onValueChange={(value) => {
                        if (value) {
                          setEditIntent(value as BrowserAnnotationIntent)
                        }
                      }}
                      className="mt-1.5 h-7 w-full [&_[data-slot=toggle-group-item]]:h-7 [&_[data-slot=toggle-group-item]]:flex-1 [&_[data-slot=toggle-group-item]]:px-1.5"
                      aria-label={t(
                        'auto.components.browser.pane.annotate.browser.page.annotation.tray.449d2c2629',
                        'Annotation intent'
                      )}
                    >
                      {BROWSER_ANNOTATION_INTENT_OPTIONS.map((option) => {
                        const Icon = option.icon
                        return (
                          <ToggleGroupItem
                            key={option.value}
                            value={option.value}
                            aria-label={option.label}
                            className="gap-1 text-[11px] data-[state=on]:border-foreground/20 data-[state=on]:bg-foreground/10 data-[state=on]:text-foreground data-[state=on]:shadow-xs data-[state=on]:hover:bg-foreground/15 data-[state=on]:hover:text-foreground"
                          >
                            <Icon className="size-3" />
                            <span>{option.label}</span>
                          </ToggleGroupItem>
                        )
                      })}
                    </ToggleGroup>
                    <div className="mt-1.5 flex justify-end gap-1.5">
                      <Button size="xs" variant="ghost" onClick={handleCancelEdit}>
                        {t(
                          'auto.components.browser.pane.annotate.browser.page.annotation.tray.024467ceac',
                          'Cancel'
                        )}
                      </Button>
                      <Button size="xs" disabled={!canSaveEdit} onClick={handleSaveEdit}>
                        {t(
                          'auto.components.browser.pane.annotate.browser.page.annotation.tray.c16f932cb3',
                          'Save'
                        )}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="min-w-0 flex-1">
                      {(() => {
                        const targets = getBrowserAnnotationPayloads(annotation)
                        if (targets.length === 1) {
                          return (
                            <div className="truncate font-medium text-foreground">
                              {annotation.payload.target.accessibility.accessibleName ||
                                annotation.payload.target.textSnippet ||
                                annotation.payload.target.tagName}
                            </div>
                          )
                        }
                        return (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="font-medium text-foreground">
                              {t('browser.annotateTray.elementCount', '{{count}} elements', {
                                count: targets.length
                              })}
                            </span>
                            {targets.slice(0, 3).map((item, targetIndex) => (
                              <span
                                key={`${annotation.id}-${targetIndex}`}
                                title={item.target.selector}
                                className="inline-flex max-w-28 items-center gap-1 truncate rounded bg-muted px-1 py-0.5 font-mono text-3xs text-muted-foreground"
                              >
                                {item.target.tagName}
                              </span>
                            ))}
                            {targets.length > 3 ? (
                              <span className="text-3xs text-muted-foreground">
                                +{targets.length - 3}
                              </span>
                            ) : null}
                          </div>
                        )
                      })()}
                      <div className="mt-0.5 line-clamp-2 text-muted-foreground">
                        {annotation.comment}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span>{annotation.intent}</span>
                        {annotation.imagePaths?.length ? (
                          <span className="flex items-center gap-0.5">
                            <ImageIcon className="size-3" />
                            {annotation.imagePaths.length}
                          </span>
                        ) : null}
                        {currentUrl !== undefined &&
                        !browserAnnotationMatchesPageUrl(
                          annotation.payload.page.sanitizedUrl,
                          currentUrl
                        ) ? (
                          <span className="truncate" title={annotation.payload.page.sanitizedUrl}>
                            {annotation.payload.page.sanitizedUrl}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-start gap-0.5">
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="can-hover:opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100"
                        onClick={() => handleStartEdit(annotation)}
                        aria-label={t(
                          'auto.components.browser.pane.annotate.browser.page.annotation.tray.09a7c1df70',
                          'Edit annotation {{value0}}',
                          { value0: index + 1 }
                        )}
                      >
                        <Pencil className="size-3" />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="can-hover:opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100"
                        onClick={() => handleDeleteBrowserAnnotation(annotation.id)}
                        aria-label={t(
                          'auto.components.browser.pane.BrowserPane.f2d0c22d67',
                          'Delete annotation {{value0}}',
                          { value0: index + 1 }
                        )}
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )
          })}
        </div>
      </Collapse>
    </div>
  )
}
