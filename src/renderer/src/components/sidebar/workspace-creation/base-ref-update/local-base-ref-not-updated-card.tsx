import { useId, useRef, useState } from 'react'
import { CheckIcon, ChevronRight, InfoIcon, OctagonXIcon, TriangleAlertIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useToastHeightChange } from '@/components/ui/toast-height-change'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export type LocalBaseRefCardTone = 'info' | 'warning' | 'success' | 'error'

export type LocalBaseRefCardAction = {
  label: string
  tooltip?: string
  /** Shown while the action runs; the button stays in place, disabled. */
  pending?: boolean
  onClick: () => void
}

function ToneIcon({ tone }: { tone: LocalBaseRefCardTone }): React.JSX.Element {
  if (tone === 'success') {
    return <CheckIcon className="size-4 shrink-0 text-status-success" aria-hidden="true" />
  }
  if (tone === 'info') {
    return <InfoIcon className="size-4 shrink-0" aria-hidden="true" />
  }
  if (tone === 'error') {
    return <OctagonXIcon className="size-4 shrink-0" aria-hidden="true" />
  }
  return <TriangleAlertIcon className="size-4 shrink-0" aria-hidden="true" />
}

function ActionButton({ action }: { action: LocalBaseRefCardAction }): React.JSX.Element {
  const button = (
    <Button
      type="button"
      variant="secondary"
      size="xs-notice"
      disabled={action.pending}
      aria-busy={action.pending || undefined}
      onClick={action.onClick}
    >
      {action.label}
    </Button>
  )
  if (!action.tooltip || action.pending) {
    return button
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {action.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

// Why: the raw Git guidance (incl. the owner worktree path) stays behind the title so the card reads in one line.
export function LocalBaseRefNotUpdatedCard({
  tone = 'warning',
  title,
  titleText,
  reason,
  reasonText,
  action,
  details,
  defaultOpen = false,
  closeLabel,
  onClose,
  onResize
}: {
  tone?: LocalBaseRefCardTone
  title: React.ReactNode
  /** The whole title, for hover when it is shortened. */
  titleText: string
  reason: React.ReactNode
  reasonText: string
  action?: LocalBaseRefCardAction
  /** Behind the title's chevron; no chevron without it. */
  details?: React.ReactNode
  /** Opens the details on first show, for something the user must not miss. */
  defaultOpen?: boolean
  closeLabel: string
  onClose: () => void
  onResize: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen)
  const detailId = useId()
  const cardRef = useRef<HTMLDivElement>(null)
  useToastHeightChange(cardRef, onResize)
  const titleContent = (
    <span className="flex min-w-0 items-center overflow-hidden" title={titleText}>
      {title}
    </span>
  )
  return (
    <div
      ref={cardRef}
      data-toast-card
      className="relative flex w-full flex-col gap-1 rounded-[var(--radius)] border border-[var(--notice-border)] bg-[var(--notice-surface)] p-3 text-[13px] leading-5 text-popover-foreground shadow-notice"
    >
      <NoticeCloseButton label={closeLabel} onClick={onClose} />
      <div className="flex items-center gap-2">
        <ToneIcon tone={tone} />
        {details ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1 rounded-sm text-left font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={() => setOpen((value) => !value)}
            // Why: the title is laid out in parts; name the button with the whole title.
            aria-label={titleText}
            aria-expanded={open}
            aria-controls={detailId}
          >
            {titleContent}
            <ChevronRight
              aria-hidden="true"
              className={`size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
            />
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 font-medium">{titleContent}</div>
        )}
      </div>
      <div className="flex items-center gap-2 pl-6">
        <p
          className="flex min-w-0 flex-1 items-baseline overflow-hidden text-popover-foreground/80"
          title={reasonText}
        >
          {reason}
        </p>
        {action ? <ActionButton action={action} /> : null}
      </div>
      {open && details ? (
        <div id={detailId} className="ml-6">
          {details}
        </div>
      ) : null}
    </div>
  )
}

/** The raw Git guidance or output, in the card's detail box. */
export function LocalBaseRefCardDetailText({ text }: { text: string }): React.JSX.Element {
  return (
    <p className="mt-1 select-text whitespace-pre-wrap rounded-md bg-muted px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
      {text}
    </p>
  )
}

/** One-line text that loses its end when it does not fit. */
export function TruncatedLine({ text }: { text: string }): React.JSX.Element {
  return <span className="min-w-0 truncate">{text}</span>
}

const NAME_TAIL_LENGTH = 8

/**
 * Words beside a name that truncate, or wrap out of sight when fewer than 3 characters fit, so a
 * line never shows a lone "N" or "ha". `fill` takes whatever width the line has left.
 */
function CrampedWords({
  text,
  fill = false,
  yieldFirst = false
}: {
  text: string
  fill?: boolean
  /** Gives way before the name beside it does. */
  yieldFirst?: boolean
}): React.JSX.Element {
  return (
    <span
      className={`flex h-5 min-w-0 flex-wrap overflow-hidden ${fill ? 'flex-1 basis-0' : ''} ${yieldFirst ? 'shrink-[1000]' : ''}`}
    >
      {/* Why a zero-width first item: a lone flex item never wraps, so the words need a partner. */}
      <span className="w-0 overflow-hidden" aria-hidden="true">
        {'\u200b'}
      </span>
      <span
        className={`min-w-[3ch] truncate whitespace-pre ${fill ? 'max-w-max flex-1 basis-[3ch]' : ''}`}
      >
        {text}
      </span>
    </span>
  )
}

/** A branch name that loses its middle, not its end, so `release/20…hotfixes` stays recognizable. */
export function MiddleTruncatedName({
  name,
  code = false,
  tailLength = NAME_TAIL_LENGTH
}: {
  name: string
  code?: boolean
  /** Characters kept at the end: always for a code chip, while there is room otherwise. */
  tailLength?: number
}): React.JSX.Element {
  const chars = Array.from(name)
  const head = chars.slice(0, -tailLength).join('')
  const tail = chars.slice(-tailLength).join('')
  // Why a large shrink: beside other words in a flex line, the name gives way first.
  if (!code) {
    // Takes whatever the line leaves: the head shortens first, then the tail loses its start.
    return (
      <span className="flex min-w-0 overflow-hidden whitespace-pre">
        <span className="min-w-0 shrink-[1000] truncate">{head}</span>
        <span className="flex min-w-0 justify-end overflow-hidden">{tail}</span>
      </span>
    )
  }
  const style =
    'shrink-[1000] rounded bg-accent px-[3px] font-mono text-[12px] text-popover-foreground'
  if (chars.length <= tailLength + 2) {
    return <span className={`${style} min-w-[4ch] truncate whitespace-pre`}>{name}</span>
  }
  // The chip never gets narrower than "x…" plus its tail; past that, the words around it give way.
  return (
    <span
      className={`${style} flex min-w-0 whitespace-pre`}
      style={{ minWidth: `calc(${tailLength + 2}ch + 6px)` }}
    >
      <span className="min-w-0 truncate">{head}</span>
      <span className="shrink-0">{tail}</span>
    </span>
  )
}

const NAME_SLOT = ''

/**
 * Copy with one name in it, laid out so only the name shortens: the words around it never get cut.
 * `format` is the translated copy with the name replaced by `slot`.
 */
export function TextAroundName({
  format,
  name,
  code = false,
  tailLength
}: {
  format: (slot: string) => string
  name: string
  code?: boolean
  tailLength?: number
}): React.JSX.Element {
  const parts = format(NAME_SLOT).split(NAME_SLOT)
  if (parts.length !== 2) {
    return <TruncatedLine text={format(name)} />
  }
  const [before, after] = parts
  if (!code) {
    // A title's state words ("not updated", "synced") stay whole at every width; only the name gives way.
    const short = Array.from(name).length <= NAME_TAIL_LENGTH * 2
    return (
      <>
        {before ? <span className="flex-none whitespace-pre">{before}</span> : null}
        {short ? (
          <span className="min-w-0 truncate whitespace-pre">{name}</span>
        ) : (
          <MiddleTruncatedName name={name} tailLength={tailLength} />
        )}
        {after ? <span className="flex-none whitespace-pre">{after}</span> : null}
      </>
    )
  }
  // The words shrink only once the name is at its minimum (it shrinks 1000x faster).
  return (
    <>
      {before ? <CrampedWords text={before} /> : null}
      <MiddleTruncatedName name={name} code={code} tailLength={tailLength} />
      {after ? <span className="min-w-0 truncate whitespace-pre">{after}</span> : null}
    </>
  )
}

/** A line naming the backup branch, which shortens in the middle so its words stay whole. */
export function backupLine(
  format: (slot: string) => string,
  branch: string,
  backupBranch: string
): React.ReactNode {
  return (
    <TextAroundName
      format={format}
      name={backupBranch}
      code
      tailLength={backupTailLength(branch, backupBranch)}
    />
  )
}

export function branchTitle(
  format: (slot: string) => string,
  branch: string
): { title: React.ReactNode; titleText: string } {
  return { title: <TextAroundName format={format} name={branch} />, titleText: format(branch) }
}

/**
 * Copy that leads with a code-styled name, e.g. "New branch main-backup has your 2 commits".
 * The name keeps its full width up to 120px (it shortens in the middle only past that, or when even
 * the words before it are gone and the line is still too narrow).
 * The words after it fill what is left and truncate, or drop out entirely when not even 3 characters
 * fit; the words before it give way last, the same way.
 */
export function NameLedLine({
  format,
  name,
  tailLength
}: {
  format: (slot: string) => string
  name: string
  tailLength: number
}): React.JSX.Element {
  const parts = format(NAME_SLOT).split(NAME_SLOT)
  if (parts.length !== 2) {
    return <TruncatedLine text={format(name)} />
  }
  const [before, after] = parts
  const chars = Array.from(name)
  const split = chars.length > tailLength + 2
  return (
    <>
      {before ? <CrampedWords text={before} yieldFirst /> : null}
      <span className="flex min-w-0 max-w-[120px] overflow-hidden whitespace-pre rounded bg-accent px-[3px] font-mono text-[12px] text-popover-foreground">
        {split ? (
          <>
            <span className="min-w-0 truncate">{chars.slice(0, -tailLength).join('')}</span>
            <span className="shrink-0">{chars.slice(-tailLength).join('')}</span>
          </>
        ) : (
          <span className="min-w-0 truncate">{name}</span>
        )}
      </span>
      {after ? <CrampedWords text={after} fill /> : null}
    </>
  )
}

/** Keeps `backup-2` after the "…": it tells the new branch apart from the synced one. */
export function backupTailLength(branch: string, backupBranch: string): number {
  return Math.max(1, Array.from(backupBranch).length - Array.from(branch).length - 1)
}
