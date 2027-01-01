import { terminalSafeLine } from '#shared/terminal/output/terminal-safe-text'
import type { WorktreeBranchDeleteOutcome } from '../../shared/worktree/create-types'
import {
  formatArchiveHookNonBlockingFailure,
  type ArchiveHookFailure,
  formatArchiveHookOverride,
  type ArchiveHookOverride,
  type ArchiveHookSkipped
} from '../../shared/worktree/removal/archive-hook-removal-gate'

type HookWarningResult = {
  warning?: string
  archiveHookFailed?: ArchiveHookFailure
  archiveHookOverride?: ArchiveHookOverride
  archiveHookSkipped?: ArchiveHookSkipped
}

type PreservedBranchResult = {
  branchDeleteOutcome?: WorktreeBranchDeleteOutcome
  preservedBranch?: {
    branchName: string
    reason?: 'detached-commits' | 'protected' | 'unverified'
  }
}

export function printHookWarning(result: HookWarningResult, json: boolean, skip = false): void {
  if (skip) {
    delete result.archiveHookSkipped
  }
  if (skip && result.warning?.startsWith('orca.yaml archive hook skipped for ')) {
    const end = '; pass --run-hooks to run it.'
    const index = result.warning.indexOf(end)
    if (index !== -1) {
      result.warning = result.warning.slice(index + end.length).trim() || undefined
    }
  }
  if (json) {
    return
  }
  if (result.warning) {
    console.error(`warning: ${result.warning}`)
  }
  if (
    result.archiveHookSkipped &&
    (!result.warning || result.archiveHookSkipped.reason !== 'skipped')
  ) {
    const message = {
      'checkout-missing':
        "archive script didn't run because the worktree checkout was already missing.",
      'not-attempted':
        "archive script didn't run because the unregistered worktree checkout was deleted directly; run the archive script manually from the repository if cleanup is still needed.",
      'checkout-only':
        "archive script didn't run because only the deleted checkout's orca.yaml has it and the project root has no orca.yaml; save it in Project Settings › Hooks in Orca to run it before the next removal.",
      skipped:
        "archive script didn't run; pass --run-hooks to run it, or run it manually from the repository.",
      'settings-changed':
        'Skipped the archive script because the local command or its source setting changed before launch.',
      'not-approved':
        'Skipped the unapproved archive script in orca.yaml. Review and approve it in Orca.',
      'changed-since-approval':
        'Skipped the archive script because orca.yaml changed since approval. Review it again in Orca.',
      unreadable: 'Skipped the archive script because Orca could not read orca.yaml.'
    }
    console.error(`warning: ${message[result.archiveHookSkipped.reason]}`)
  }
  const { archiveHookFailed, archiveHookOverride } = result
  const failure = archiveHookFailed
    ? formatArchiveHookNonBlockingFailure(archiveHookFailed)
    : archiveHookOverride && formatArchiveHookOverride(archiveHookOverride)
  if (failure) {
    console.error(`warning: ${terminalSafeLine(failure).replaceAll(/\s+/g, ' ').trim()}`)
  }
}

export function printPreservedBranchWarning(result: PreservedBranchResult, json: boolean): void {
  if (json) {
    return
  }
  if (result.preservedBranch) {
    const { branchName, reason } = result.preservedBranch
    if (reason === 'protected' || reason === 'unverified') {
      console.error(
        reason === 'protected'
          ? `warning: kept protected branch "${branchName}"`
          : `warning: kept "${branchName}" because Git could not verify the default branch`
      )
      return
    }
    console.error(
      reason === 'detached-commits'
        ? `warning: saved the workspace's unpushed commits on new local branch "${branchName}"`
        : `warning: local branch "${branchName}" was kept because Git could not safely delete it`
    )
    return
  }
  if (result.branchDeleteOutcome === 'checked-out') {
    console.error('warning: local branch was kept because it is checked out in another worktree')
  }
}
