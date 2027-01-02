import React from 'react'
import { Check, ChevronDown, ChevronUp, Copy, TriangleAlert } from 'lucide-react'
import { useCopyFeedbackState } from '@/components/right-sidebar/source-control/notes/copy-feedback'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeScanFailureKind } from '#shared/worktree/catalog/worktree-scan-failure'
import type { RepoScanFailure } from '../../../repo/toolchain/repo-scan-failure'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'
import { appStoreActions } from '@/store/actions'

// The card's height with a long reason under Details, plus its gap to the icon and the window edge.
const EXPANDED_CARD_ROOM = 248

/** The text that Copy details puts on the clipboard. */
function scanDiagnostics(
  repo: Repo,
  { executionHostId, isLocalMac, reason }: RepoScanFailure
): string {
  return [
    `Repository: ${repo.displayName}`,
    ...(isLocalMac
      ? [`Path: ${repo.path}`, 'Client platform: macOS']
      : [`Execution host: ${executionHostId}`]),
    `Failure: ${reason}`
  ].join('\n')
}

/** Why: a card that fits below only until Details opens would jump above the icon, out from under the
 *  pointer, and close. This picks the side with room for both up front. */
function sideWithRoom(trigger: HTMLElement | null): 'top' | 'bottom' {
  const icon = trigger?.getBoundingClientRect()
  const roomBelow = window.innerHeight - (icon?.bottom ?? 0)
  const roomAbove = icon?.top ?? 0
  return roomBelow < EXPANDED_CARD_ROOM && roomAbove > roomBelow ? 'top' : 'bottom'
}

/** When the card opens and closes, and where the focus goes between it and its icon. */
function useScanFailureCard() {
  const [open, setOpen] = React.useState(false)
  const [detailsOpen, setDetailsOpen] = React.useState(false)
  const [side, setSide] = React.useState<'top' | 'bottom'>('bottom')
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const cardRef = React.useRef<HTMLDivElement>(null)
  // Set while focus returns to the icon, so that focus does not reopen the card it just left.
  const returningFocusRef = React.useRef(false)
  const escapingRef = React.useRef(false)

  const returnFocusToTrigger = (): void => {
    returningFocusRef.current = true
    triggerRef.current?.focus()
    returningFocusRef.current = false
  }

  const focusIsInCard = (): boolean => !!cardRef.current?.contains(document.activeElement)

  // Each hover starts from the short card, not from wherever the last one was left.
  const closeCard = (): void => {
    setOpen(false)
    setDetailsOpen(false)
  }

  const handleOpenChange = (next: boolean): void => {
    const escaping = escapingRef.current
    escapingRef.current = false
    if (!next && focusIsInCard()) {
      // Why: a pointer drifting off the card must not pull it from under keyboard focus; Escape still closes.
      if (isKeyboardOrVirtualFocus() && !escaping) {
        return
      }
      // A card closing under focus would drop focus to the page; keep it on the icon.
      returnFocusToTrigger()
    }
    if (next) {
      setSide(sideWithRoom(triggerRef.current))
      setOpen(true)
    } else {
      closeCard()
    }
  }

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // Why: the card is portaled, so React would bubble its keys to the header's collapse toggle.
    event.stopPropagation()
    if (event.key !== 'Tab') {
      return
    }
    const controls = [...(cardRef.current?.querySelectorAll<HTMLElement>('button') ?? [])]
    if (controls.length === 0) {
      return
    }
    if (event.shiftKey && event.target === controls[0]) {
      event.preventDefault()
      returnFocusToTrigger()
    } else if (!event.shiftKey && event.target === controls.at(-1)) {
      // Tab continues from the icon to whatever follows it in the sidebar, and the card closes.
      returnFocusToTrigger()
    }
  }

  return {
    open,
    side,
    detailsOpen,
    setDetailsOpen,
    triggerRef,
    cardRef,
    escapingRef,
    returningFocusRef,
    closeCard,
    handleOpenChange,
    handleCardKeyDown
  }
}

export function RepoScanUnavailableBadge({
  repo,
  failure
}: {
  repo: Repo
  failure: RepoScanFailure
}): React.JSX.Element {
  const t = useTranslate()
  const fetchWorktrees = appStoreActions.fetchWorktrees
  const [pending, setPending] = React.useState(false)
  // Counts copies in the feedback window, so each copy changes the announced text and is read again.
  const [copyCount, showCopyCount] = useCopyFeedbackState(0)
  // A ref, not render state: copies whose clipboard writes overlap must still get distinct counts.
  const copySequenceRef = React.useRef(0)
  const copied = copyCount > 0
  const {
    open,
    side,
    detailsOpen,
    setDetailsOpen,
    triggerRef,
    cardRef,
    escapingRef,
    returningFocusRef,
    closeCard,
    handleOpenChange,
    handleCardKeyDown
  } = useScanFailureCard()
  const detailsId = React.useId()
  const title = t(
    'auto.components.sidebar.RepoScanUnavailableIndicator.title',
    'Worktree scan failed for {{value0}}',
    { value0: repo.displayName }
  )
  const retryLabel = t('auto.components.sidebar.RepoScanUnavailableIndicator.retry', 'Retry scan')
  const cardTitle = t(
    'auto.components.sidebar.RepoScanUnavailableIndicator.cardTitle',
    "Couldn't scan worktrees"
  )
  const { executionHostId, kind: failureKind, reason } = failure
  const causeByKind: Partial<Record<WorktreeScanFailureKind, string>> = {
    'xcode-license': t(
      'auto.components.sidebar.RepoScanUnavailableIndicator.xcodeLicenseCause',
      'Accept the Xcode license to run Git.'
    ),
    'developer-tools': t(
      'auto.components.sidebar.RepoScanUnavailableIndicator.developerToolsCause',
      'Apple developer tools are missing.'
    ),
    'architecture-mismatch': t(
      'auto.components.sidebar.RepoScanUnavailableIndicator.architectureMismatchCause',
      "Git doesn't match this host's CPU."
    )
  }
  const cause = causeByKind[failureKind]
  const diagnosticText = scanDiagnostics(repo, failure)

  const copyDiagnostics = async (): Promise<void> => {
    const copied = await copyClipboardText({
      text: diagnosticText,
      failureMessage: t('browser.grabToast.copyFailed', "Couldn't copy")
    })
    if (copied) {
      copySequenceRef.current += 1
      showCopyCount(copySequenceRef.current)
    }
  }

  const retry = (): void => {
    if (pending) {
      return
    }
    setPending(true)
    void fetchWorktrees(repo.id, { executionHostId }).finally(() => setPending(false))
  }

  return (
    <TooltipProvider disableHoverableContent={false}>
      <Tooltip open={open} onOpenChange={handleOpenChange}>
        <TooltipTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            data-repo-header-action=""
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] text-destructive',
              pending && 'opacity-60'
            )}
            aria-label={`${title}. ${retryLabel}`}
            aria-busy={pending}
            // Why not disabled: focus returns here from the card, and a disabled button cannot take it.
            aria-disabled={pending}
            onKeyDown={(event) => {
              stopRepoHeaderKeyboardToggle(event)
              if (open && event.key === 'Tab' && !event.shiftKey) {
                const first = cardRef.current?.querySelector<HTMLElement>('button')
                if (first) {
                  event.preventDefault()
                  first.focus()
                }
              }
            }}
            onFocus={(event) => {
              if (returningFocusRef.current) {
                event.preventDefault()
              }
            }}
            onBlur={(event) => {
              // Why: moving focus into the card must not close it.
              if (
                event.relatedTarget instanceof Node &&
                cardRef.current?.contains(event.relatedTarget)
              ) {
                event.preventDefault()
              }
            }}
            onPointerDown={handleRepoHeaderActionPointerDown}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              retry()
            }}
          >
            <TriangleAlert className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent
          ref={cardRef}
          // Why notice-card: the sidebar is itself a lifted surface, so the card steps up from it as toasts do.
          variant="notice-card"
          side={side}
          sideOffset={8}
          collisionPadding={8}
          aria-label={cause ? `${cardTitle}. ${cause}` : cardTitle}
          data-repo-scan-failure-card=""
          onKeyDown={handleCardKeyDown}
          onEscapeKeyDown={() => {
            escapingRef.current = true
          }}
          onBlur={(event) => {
            const next = event.relatedTarget
            if (
              next instanceof Node &&
              !cardRef.current?.contains(next) &&
              !triggerRef.current?.contains(next)
            ) {
              closeCard()
            }
          }}
          // Why: React bubbles portal events to the project header, whose handlers would collapse or drag it.
          onPointerDown={stopHeaderEvent}
          onMouseDown={stopHeaderEvent}
          onClick={stopHeaderEvent}
          onDoubleClick={stopHeaderEvent}
          onContextMenu={stopHeaderEvent}
          onWheel={stopHeaderEvent}
        >
          <div className="text-[13px] leading-[18px] font-medium">{cardTitle}</div>
          {cause ? (
            // Why title: a longer translation can truncate, and the full cause stays one hover away.
            <div className="mt-0.5 truncate text-muted-foreground" title={cause}>
              {cause}
            </div>
          ) : null}
          <div className="mt-2.5 flex items-center justify-end gap-1.5">
            <Button
              variant="ghost-muted"
              size="xs"
              className="mr-auto -ml-1.5"
              aria-expanded={detailsOpen}
              aria-controls={detailsOpen ? detailsId : undefined}
              onClick={() => setDetailsOpen((value) => !value)}
            >
              {t('auto.components.sidebar.RepoScanUnavailableIndicator.details', 'Details')}
              {detailsOpen ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
            </Button>
            <Button
              variant="outline"
              size="xs"
              className="relative"
              aria-disabled={pending}
              aria-busy={pending}
              onClick={retry}
            >
              {/* The label keeps its space and accessible name under the spinner, so the button never changes width. */}
              <span className={cn(pending && 'opacity-0')}>
                {t('auto.components.sidebar.RepoScanUnavailableIndicator.retryButton', 'Retry')}
              </span>
              {pending ? (
                <span className="absolute inset-0 flex items-center justify-center">
                  <LoadingSpinner className="size-3" />
                </span>
              ) : null}
            </Button>
          </div>
          {detailsOpen ? (
            <div id={detailsId} className="relative mt-2 rounded-md border border-border">
              <div className="max-h-24 overflow-auto p-1.5 pr-6 font-mono text-[11px] leading-[15px] wrap-anywhere text-muted-foreground scrollbar-sleek">
                {reason}
              </div>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                className="absolute top-1 right-1 size-[18px]"
                aria-label={t(
                  'auto.components.sidebar.RepoScanUnavailableIndicator.copyDetails',
                  'Copy details'
                )}
                onClick={() => void copyDiagnostics()}
              >
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </Button>
              <span className="sr-only" aria-live="polite">
                {copied
                  ? t('auto.components.sidebar.RepoScanUnavailableIndicator.copied', 'Copied') +
                    (copyCount % 2 === 0 ? '\u00a0' : '')
                  : ''}
              </span>
            </div>
          ) : null}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

function stopHeaderEvent(event: React.SyntheticEvent): void {
  event.stopPropagation()
}
