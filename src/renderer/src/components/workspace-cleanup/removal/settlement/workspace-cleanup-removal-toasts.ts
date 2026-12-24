import { createElement } from 'react'
import { toast } from 'sonner'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupFailureReasonCode,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { localizeWorktreeRemovalWarning } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import { stripAnsiEscapeSequences } from '../../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import {
  classifyWorktreeForceDeleteReason,
  worktreeRemovalDiagnostic,
  isLockedWorktreeRemovalError
} from '../../../../../../shared/worktree/removal/removal'
import { isNestedWorktreeRemovalError } from '../../../../../../shared/worktree/removal/nested-removal'
import { showPreservedBranchBatchToast } from '../../../sidebar/workspace-actions/deletion/preserved-branch-batch-toast'
import { getWorkspaceCleanupFailureIdentity } from '../run/workspace-cleanup-run-reporter'
import {
  MAX_FAILURE_ROWS,
  WorkspaceCleanupFailureToastBody,
  WorkspaceCleanupKeptToastBody,
  WorkspaceCleanupToastTitle,
  type WorkspaceCleanupFailureToastRow
} from './WorkspaceCleanupRemovalToastBody'

export { MAX_FAILURE_ROWS }

const BIDI_FSI = '\u2068'
const BIDI_PDI = '\u2069'
const SINGLE_TITLE_NAME_MAX_COLS = 20

function isolateBidi(value: string): string {
  return `${BIDI_FSI}${value}${BIDI_PDI}`
}

function isWideDisplayChar(char: string): boolean {
  const cp = char.codePointAt(0)
  if (cp === undefined) {
    return false
  }
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
}

function displayColumnWidth(char: string): number {
  return isWideDisplayChar(char) ? 2 : 1
}

function middleTruncateName(value: string, maxColumns = SINGLE_TITLE_NAME_MAX_COLS): string {
  const chars = Array.from(value)
  let totalCols = 0
  for (const char of chars) {
    totalCols += displayColumnWidth(char)
  }
  if (totalCols <= maxColumns) {
    return value
  }
  const budget = maxColumns - 1
  const headBudget = Math.ceil(budget / 2)
  const tailBudget = Math.floor(budget / 2)
  let headCols = 0
  const headChars: string[] = []
  for (const char of chars) {
    const width = displayColumnWidth(char)
    if (headCols + width > headBudget) {
      break
    }
    headChars.push(char)
    headCols += width
  }
  let tailCols = 0
  const tailChars: string[] = []
  for (let i = chars.length - 1; i >= headChars.length; i -= 1) {
    const width = displayColumnWidth(chars[i])
    if (tailCols + width > tailBudget) {
      break
    }
    tailChars.push(chars[i])
    tailCols += width
  }
  tailChars.reverse()
  return `${headChars.join('')}…${tailChars.join('')}`
}

function classifyFailureReasonCode(
  failure: WorkspaceCleanupFailure,
  message: string
): WorkspaceCleanupFailureReasonCode {
  const cleanedRaw = worktreeRemovalDiagnostic(message)
  if (failure.reasonCode) {
    return failure.reasonCode
  }
  if (
    isLockedWorktreeRemovalError(cleanedRaw) ||
    /\bis locked\b/i.test(cleanedRaw) ||
    cleanedRaw.includes('git worktree unlock')
  ) {
    return 'locked-by-git'
  }
  if (isNestedWorktreeRemovalError(cleanedRaw)) {
    return 'nested-workspace-failed'
  }
  if (
    classifyWorktreeForceDeleteReason(cleanedRaw) === 'dirty' ||
    /\buncommitted changes\b/i.test(cleanedRaw)
  ) {
    return 'uncommitted-changes'
  }
  if (/\bagent(?: session)? is (?:still )?running\b/i.test(cleanedRaw)) {
    return 'agent-running'
  }
  return 'removal-failed'
}

function getShortFailureReason(code: WorkspaceCleanupFailureReasonCode): string {
  switch (code) {
    case 'uncommitted-changes':
      return translate(
        'workspaceCleanup.removal.toast.reason.uncommittedChanges',
        'Uncommitted changes'
      )
    case 'locked-by-git':
      return translate('workspaceCleanup.removal.toast.reason.lockedByGit', 'Locked by Git')
    case 'agent-running':
      return translate('workspaceCleanup.removal.toast.reason.agentRunning', 'Agent is running')
    case 'git-status-unavailable':
      return translate(
        'workspaceCleanup.removal.toast.reason.gitStatusUnavailable',
        "Couldn't check Git status"
      )
    case 'changed-since-confirmation':
      return translate(
        'workspaceCleanup.removal.toast.reason.changedSinceConfirmation',
        'Changed since confirmation'
      )
    case 'nested-workspace-failed':
      return translate(
        'workspaceCleanup.removal.toast.reason.nestedWorkspaceFailed',
        "Nested workspace couldn't be removed"
      )
    case 'workspace-missing':
      return translate(
        'workspaceCleanup.removal.toast.reason.workspaceMissing',
        'Workspace no longer exists'
      )
    case 'force-needs-approval':
      return translate(
        'workspaceCleanup.removal.toast.reason.forceNeedsApproval',
        'Needs confirmation before force delete'
      )
    case 'host-owner-unclear':
      return translate(
        'workspaceCleanup.removal.toast.reason.hostOwnerUnclear',
        'Host owner unclear'
      )
    case 'paired-server-update-required':
      return translate(
        'workspaceCleanup.removal.toast.reason.pairedServerUpdateRequired',
        'Paired server needs an update'
      )
    case 'removal-failed':
      return translate('workspaceCleanup.removal.toast.reason.removalFailed', 'Removal failed')
  }
}

function formatKeptFoldersSummary(count: number): string {
  return translate(
    'workspaceCleanup.removal.toast.keptFolders',
    '{{count}} folders kept for new checkouts',
    {
      count,
      defaultValue_one: '{{count}} folder kept for new checkout'
    }
  )
}

function formatFailureRow(
  failure: WorkspaceCleanupFailure,
  index: number
): WorkspaceCleanupFailureToastRow {
  const name = failure.displayName || failure.branch || failure.worktreeId
  const rawSource =
    failure.rawError !== undefined
      ? failure.rawError
      : failure.reasonCode === undefined
        ? failure.message
        : undefined
  const cleanedRaw = rawSource !== undefined ? stripAnsiEscapeSequences(rawSource).trim() : ''
  const reasonCode = classifyFailureReasonCode(failure, cleanedRaw)
  const shortReason = getShortFailureReason(reasonCode)
  const rawDetail =
    cleanedRaw && cleanedRaw !== shortReason
      ? localizeWorktreeRemovalWarning(cleanedRaw)
      : undefined

  return {
    id: `${failure.executionHostId ?? ''}:${failure.worktreeId}:${index}`,
    name,
    shortReason,
    ...(rawDetail ? { rawDetail } : {})
  }
}

function buildRawDetailsText(rows: readonly WorkspaceCleanupFailureToastRow[]): string | undefined {
  const entries: string[] = []
  for (const row of rows) {
    if (row.rawDetail) {
      entries.push(`${isolateBidi(row.name)}\n${row.rawDetail}`)
    }
  }
  return entries.length > 0 ? entries.join('\n\n') : undefined
}

export function showWorkspaceCleanupRemovalResultToasts(
  result: WorkspaceCleanupRemoveResult,
  pendingSettlementFailures?: ReadonlySet<WorkspaceCleanupFailure>,
  canReportFailure?: (identity: string) => boolean
): void {
  if (result.preservedBranches && result.preservedBranches.length > 0) {
    showPreservedBranchBatchToast(result.removedIds.length, result.preservedBranches)
  }
  const failures = canReportFailure
    ? result.failures.filter((failure) =>
        canReportFailure(getWorkspaceCleanupFailureIdentity(failure))
      )
    : result.failures
  const definitiveFailures = pendingSettlementFailures
    ? failures.filter((failure) => !pendingSettlementFailures.has(failure))
    : failures
  const keptFolders = (result.keptReplacementFolders ?? []).filter((folder) =>
    canReportFailure ? canReportFailure(getWorkspaceCleanupFailureIdentity(folder)) : true
  )

  if (definitiveFailures.length > 0) {
    const rows = definitiveFailures.map(formatFailureRow)
    const singleName = rows.length === 1 ? rows[0].name : undefined
    const titleText =
      singleName !== undefined
        ? translate('workspaceCleanup.removal.toast.failedSingle', 'Couldn\'t remove "{{name}}"', {
            name: isolateBidi(middleTruncateName(singleName))
          })
        : translate(
            'workspaceCleanup.removal.toast.failedCount',
            "Couldn't remove {{count}} workspaces",
            {
              count: rows.length,
              defaultValue_one: "Couldn't remove {{count}} workspace"
            }
          )
    const fullTitleText =
      singleName !== undefined
        ? translate('workspaceCleanup.removal.toast.failedSingle', 'Couldn\'t remove "{{name}}"', {
            name: isolateBidi(singleName)
          })
        : undefined
    const keptSummary =
      keptFolders.length > 0 ? formatKeptFoldersSummary(keptFolders.length) : undefined
    const detailsText = buildRawDetailsText(rows)
    toast.error(
      createElement(WorkspaceCleanupToastTitle, {
        text: titleText,
        ...(fullTitleText && fullTitleText !== titleText ? { fullText: fullTitleText } : {})
      }),
      {
        description: createElement(WorkspaceCleanupFailureToastBody, {
          rows,
          ...(keptSummary ? { keptSummary } : {}),
          ...(detailsText ? { detailsText } : {})
        })
      }
    )
  } else if (keptFolders.length > 0) {
    const keptTitle = formatKeptFoldersSummary(keptFolders.length)
    const keptNames = keptFolders.map(
      (folder) => folder.displayName || folder.branch || folder.worktreeId
    )
    toast.info(createElement(WorkspaceCleanupToastTitle, { text: keptTitle }), {
      description: createElement(WorkspaceCleanupKeptToastBody, { names: keptNames })
    })
  }

  const stillRemovingCount = failures.length - definitiveFailures.length
  if (stillRemovingCount > 0) {
    // Timed-out rows still remove; definitive error toasts would contradict later authoritative outcomes.
    toast.info(
      translate(
        'auto.components.workspace.cleanup.backgroundRemoval.stillRemoving',
        'Still removing workspaces: {{value0}}',
        { value0: stillRemovingCount }
      )
    )
  }
}
