import { Fragment, useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { PreservedBranchForceDeleteFailure } from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import { toSafeDisplayLine } from '../../../../../../shared/text/display-text-safety'
import {
  preservedBranchFailureCopy,
  preservedBranchFailureTitle,
  type PreservedBranchFailureCopy
} from '@/store/slices/worktrees/teardown/preserved-branch-force-delete-failure'

const MAX_FAILURE_ROWS = 3
const BATCH_ROW_SLOT = /<(branch|reason)\/>/g

type BatchRowSlot = 'branch' | 'reason'
type BatchRowPart =
  | { kind: 'slot'; slot: BatchRowSlot }
  | { kind: 'text'; key: string; text: string }

// English '<branch/>: <reason/>', used when a translation breaks the slot contract.
const DEFAULT_BATCH_ROW_PARTS: readonly BatchRowPart[] = [
  { kind: 'slot', slot: 'branch' },
  { kind: 'text', key: 'before-reason', text: ': ' },
  { kind: 'slot', slot: 'reason' }
]

/** Exactly one bare <branch/> and <reason/>, any order, plain text around them; else null. */
export function parseBatchRowTemplate(template: string): BatchRowPart[] | null {
  const parts: BatchRowPart[] = []
  const seen = new Set<BatchRowSlot>()
  let textStart = 0
  for (const match of template.matchAll(BATCH_ROW_SLOT)) {
    const slot = match[1] === 'branch' ? 'branch' : 'reason'
    if (seen.has(slot)) {
      return null
    }
    seen.add(slot)
    if (match.index > textStart) {
      parts.push({
        kind: 'text',
        key: `before-${slot}`,
        text: template.slice(textStart, match.index)
      })
    }
    parts.push({ kind: 'slot', slot })
    textStart = match.index + match[0].length
  }
  if (textStart < template.length) {
    parts.push({ kind: 'text', key: 'after', text: template.slice(textStart) })
  }
  const plainText = parts.every((part) => part.kind === 'slot' || !/[<>]/.test(part.text))
  return seen.size === 2 && plainText ? parts : null
}

function useBatchRowParts(): readonly BatchRowPart[] {
  const t = useTranslate()
  return (
    parseBatchRowTemplate(t('workspaceDeletion.branchRefusal.batchRow', '<branch/>: <reason/>')) ??
    DEFAULT_BATCH_ROW_PARTS
  )
}

// Untrusted host/Git text fills the slots only as React text, never through translation markup parsing.
function BatchRowLine({
  parts,
  branch,
  reason
}: {
  parts: readonly BatchRowPart[]
  branch: React.ReactNode
  reason: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {parts.map((part) =>
        part.kind === 'text' ? (
          <Fragment key={part.key}>{part.text}</Fragment>
        ) : (
          <Fragment key={part.slot}>{part.slot === 'branch' ? branch : reason}</Fragment>
        )
      )}
    </>
  )
}

function FailedBranchName({ name }: { name: string }): React.JSX.Element {
  const displayName = toSafeDisplayLine(name)
  return (
    <bdi
      className="inline-block max-w-[55%] min-w-0 truncate align-bottom font-medium text-popover-foreground"
      title={displayName}
    >
      {displayName}
    </bdi>
  )
}

function PreservedBranchFailureReason({
  copy
}: {
  copy: PreservedBranchFailureCopy
}): React.JSX.Element {
  return <bdi className="break-words">{copy.reason}</bdi>
}

function FailureDetailsToggle({
  open,
  controls,
  onToggle
}: {
  open: boolean
  controls: string
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="ghost-muted-disclosure"
      size="xs"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      onClick={onToggle}
    >
      {t('workspaceDeletion.branchRefusal.details', 'Details')}
      <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
    </Button>
  )
}

// Focusable so keyboard users can scroll a long Git error.
function FailureDetailsBlock({
  id,
  children
}: {
  id: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      id={id}
      role="region"
      tabIndex={0}
      aria-label={t('workspaceDeletion.branchRefusal.details', 'Details')}
      className="scrollbar-sleek max-h-32 w-full min-w-0 space-y-1.5 overflow-auto rounded-md border bg-muted/40 px-2.5 py-2 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
    >
      {children}
    </div>
  )
}

function PreservedBranchFailureDescription({
  failure
}: {
  failure: PreservedBranchForceDeleteFailure
}): React.JSX.Element {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  const copy = preservedBranchFailureCopy(failure, t)
  if (copy.detail === undefined) {
    return <PreservedBranchFailureReason copy={copy} />
  }
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-1">
      <PreservedBranchFailureReason copy={copy} />
      <FailureDetailsToggle
        open={detailsOpen}
        controls={detailsId}
        onToggle={() => setDetailsOpen(!detailsOpen)}
      />
      {detailsOpen ? (
        <FailureDetailsBlock id={detailsId}>
          <bdi>{copy.detail}</bdi>
        </FailureDetailsBlock>
      ) : null}
    </div>
  )
}

function PreservedBranchSingleFailureTitle({
  branchName
}: {
  branchName: string
}): React.JSX.Element {
  const t = useTranslate()
  return <>{preservedBranchFailureTitle(branchName, t)}</>
}

/** The single-branch toast title; a component so it follows live language switches. */
export function preservedBranchFailureTitleNode(branchName: string): React.JSX.Element {
  return <PreservedBranchSingleFailureTitle branchName={branchName} />
}

/** The single-branch toast description; a component so it follows live language switches. */
export function preservedBranchFailureDescription(
  failure: PreservedBranchForceDeleteFailure
): React.JSX.Element {
  return <PreservedBranchFailureDescription failure={failure} />
}

export type PreservedBranchFailureEntry = {
  /** preservedBranchCleanupKey of the branch: stable and unique within one batch. */
  key: string
  branchName: string
  failure: PreservedBranchForceDeleteFailure
}

export function PreservedBranchFailureList({
  failures,
  onRetry
}: {
  failures: readonly PreservedBranchFailureEntry[]
  onRetry: () => void
}): React.JSX.Element {
  // Hook-scoped t so a persistent toast follows live language switches.
  const t = useTranslate()
  const parts = useBatchRowParts()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  const rows = failures.map((entry) => ({
    ...entry,
    copy: preservedBranchFailureCopy(entry.failure, t)
  }))
  // Every failure, including rows hidden past the display cap.
  const unexpected = rows.filter((row) => row.copy.detail !== undefined)
  const hiddenCount = rows.length - MAX_FAILURE_ROWS
  const retry = (
    <Button type="button" variant="destructive" size="sm" onClick={onRetry}>
      {t('workspaceDeletion.branchRefusal.retry', 'Retry')}
    </Button>
  )
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <ul className="flex w-full min-w-0 flex-col gap-1 text-sm leading-5 text-popover-foreground/80">
        {rows.slice(0, MAX_FAILURE_ROWS).map(({ key, branchName, copy }) => (
          // Block, not flex: flex would make the separator its own item and break the branch's truncation.
          <li key={key} className="min-w-0 break-words">
            <BatchRowLine
              parts={parts}
              branch={<FailedBranchName name={branchName} />}
              reason={<PreservedBranchFailureReason copy={copy} />}
            />
          </li>
        ))}
        {hiddenCount > 0 ? (
          <li className="min-w-0 break-words text-muted-foreground">
            {t('workspaceDeletion.branchRefusal.moreCount', '+{{count}} more', {
              count: hiddenCount,
              defaultValue_one: '+{{count}} more'
            })}
          </li>
        ) : null}
      </ul>
      {unexpected.length > 0 ? (
        <div className="flex items-center justify-between gap-2">
          <FailureDetailsToggle
            open={detailsOpen}
            controls={detailsId}
            onToggle={() => setDetailsOpen(!detailsOpen)}
          />
          {retry}
        </div>
      ) : (
        <div className="flex justify-end">{retry}</div>
      )}
      {/* Below the actions so it opens under Details in both reading and Tab order. */}
      {detailsOpen && unexpected.length > 0 ? (
        <FailureDetailsBlock id={detailsId}>
          {unexpected.map(({ key, branchName, copy }) => (
            <div key={key}>
              <BatchRowLine
                parts={parts}
                branch={<bdi>{toSafeDisplayLine(branchName)}</bdi>}
                reason={<bdi>{copy.detail}</bdi>}
              />
            </div>
          ))}
        </FailureDetailsBlock>
      ) : null}
    </div>
  )
}
