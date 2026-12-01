import { useTranslate } from '@/i18n/use-translate'
import type { PreservedBranchForceDeleteFailure } from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import { toSafeDisplayLine } from '../../../../../../shared/text/display-text-safety'
import {
  preservedBranchFailureCopy,
  type PreservedBranchFailureCopy
} from '@/store/slices/worktrees/teardown/preserved-branch-force-delete-failure'

const MAX_FAILURE_ROWS = 5
const BATCH_ROW_SLOT = /<(branch|reason)\/>/g

type BatchRowPart = { slot: 'branch' | 'reason' } | { text: string }

// English '<branch/>: <reason/>', used when a translation breaks the slot contract.
const DEFAULT_BATCH_ROW_PARTS: readonly BatchRowPart[] = [
  { slot: 'branch' },
  { text: ': ' },
  { slot: 'reason' }
]

/** Exactly one bare <branch/> and <reason/>, any order, plain text around them; else null. */
export function parseBatchRowTemplate(template: string): BatchRowPart[] | null {
  const parts: BatchRowPart[] = []
  const seen = new Set<string>()
  let textStart = 0
  for (const match of template.matchAll(BATCH_ROW_SLOT)) {
    const slot = match[1] as 'branch' | 'reason'
    if (seen.has(slot)) {
      return null
    }
    seen.add(slot)
    if (match.index > textStart) {
      parts.push({ text: template.slice(textStart, match.index) })
    }
    parts.push({ slot })
    textStart = match.index + match[0].length
  }
  if (textStart < template.length) {
    parts.push({ text: template.slice(textStart) })
  }
  const plainText = parts.every((part) => !('text' in part) || !/[<>]/.test(part.text))
  return seen.size === 2 && plainText ? parts : null
}

// Untrusted host/Git text renders only as React text, never through translation markup parsing.
function FailedBranchName({ name }: { name: string }): React.JSX.Element {
  const displayName = toSafeDisplayLine(name)
  return (
    <bdi
      className="inline-block max-w-[55%] min-w-0 truncate align-bottom font-medium"
      title={displayName}
    >
      {displayName}
    </bdi>
  )
}

export function PreservedBranchFailureReason({
  reason,
  fullText
}: {
  reason: string
  fullText?: string
}): React.JSX.Element {
  return (
    <bdi
      className="break-words"
      title={fullText !== undefined && fullText !== reason ? fullText : undefined}
    >
      {reason}
    </bdi>
  )
}

/** One description for the single-branch toast, shared with batch rows so both isolate host text alike. */
export function preservedBranchFailureDescription(
  copy: PreservedBranchFailureCopy
): React.ReactNode {
  return copy.kind === 'standalone' ? (
    <PreservedBranchFailureReason reason={copy.text} />
  ) : (
    <PreservedBranchFailureReason reason={copy.reason} fullText={copy.fullText} />
  )
}

export function PreservedBranchFailureRow({
  template,
  branchName,
  copy
}: {
  template: string
  branchName: string
  copy: PreservedBranchFailureCopy
}): React.JSX.Element {
  if (copy.kind === 'standalone') {
    // Already names the branch, so a <branch/> prefix would repeat it.
    return (
      <li className="min-w-0 break-words">
        <PreservedBranchFailureReason reason={copy.text} />
      </li>
    )
  }
  const parts = parseBatchRowTemplate(template) ?? DEFAULT_BATCH_ROW_PARTS
  return (
    // Block, not flex: flex would make the separator its own item and break the branch's truncation.
    <li className="min-w-0 break-words">
      {parts.map((part, index) =>
        'text' in part ? (
          part.text
        ) : part.slot === 'branch' ? (
          <FailedBranchName key={index} name={branchName} />
        ) : (
          <PreservedBranchFailureReason key={index} reason={copy.reason} fullText={copy.fullText} />
        )
      )}
    </li>
  )
}

export type PreservedBranchFailureEntry = {
  branchName: string
  failure: PreservedBranchForceDeleteFailure
}

export function PreservedBranchFailureRows({
  failures
}: {
  failures: readonly PreservedBranchFailureEntry[]
}): React.JSX.Element {
  // Hook-scoped t so a persistent toast follows live language switches.
  const t = useTranslate()
  const template = t('workspaceDeletion.branchRefusal.batchRow', '<branch/>: <reason/>')
  const hiddenCount = failures.length - MAX_FAILURE_ROWS
  return (
    <ul className="flex w-full min-w-0 flex-col gap-1 text-sm leading-5 text-popover-foreground/80">
      {failures.slice(0, MAX_FAILURE_ROWS).map(({ branchName, failure }, index) => (
        <PreservedBranchFailureRow
          key={index}
          template={template}
          branchName={branchName}
          copy={preservedBranchFailureCopy(failure, branchName, t)}
        />
      ))}
      {hiddenCount > 0 ? (
        <li className="min-w-0 break-words">
          {t('workspaceDeletion.branchRefusal.moreCount', '+{{count}} more', {
            count: hiddenCount,
            defaultValue_one: '+{{count}} more'
          })}
        </li>
      ) : null}
    </ul>
  )
}
