import type {
  WorktreeBranchDeleteOutcome,
  WorktreeCreateNameFallback
} from '#shared/worktree/create-types'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import {
  formatArchiveHookOverride,
  type ArchiveHookOverride,
  type ArchiveHookSkipped
} from '../../shared/worktree/removal/archive-hook-removal-gate'

type HookWarningResult = {
  warning?: string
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

type NameFallbackResult = {
  nameFallback?: WorktreeCreateNameFallback
}

export function printNameFallbackWarning(
  result: NameFallbackResult,
  json: boolean,
  requestedBranch?: string
): void {
  if (json || !result.nameFallback) {
    return
  }
  const { requestedName, createdName, branchName } = result.nameFallback
  const requested = escapeTerminalControlCharacters(requestedName, true)
  const created = escapeTerminalControlCharacters(createdName, true)
  const branch = escapeTerminalControlCharacters(branchName, true)
  const trimmedBranch = requestedBranch?.trim()
  if (trimmedBranch && trimmedBranch !== requestedName) {
    const branchInput = escapeTerminalControlCharacters(trimmedBranch, true)
    console.error(
      `warning: "${requested}" or branch "${branchInput}" is already taken; created "${created}" (branch "${branch}") instead.`
    )
    return
  }
  console.error(
    createdName === branchName
      ? `warning: "${requested}" is already taken as a worktree or branch name; created "${created}" instead.`
      : `warning: "${requested}" is already taken as a worktree or branch name; created "${created}" (branch "${branch}") instead.`
  )
}

export function printHookWarning(result: HookWarningResult, json: boolean): void {
  if (json) {
    return
  }
  if (result.warning) {
    console.error(`warning: ${result.warning}`)
  } else if (result.archiveHookSkipped) {
    const message =
      result.archiveHookSkipped.reason === 'checkout-missing'
        ? "archive script didn't run because the worktree checkout was already missing."
        : result.archiveHookSkipped.reason === 'not-attempted'
          ? "archive script didn't run because the unregistered worktree checkout was deleted directly; run the archive script manually from the repository if cleanup is still needed."
          : result.archiveHookSkipped.reason === 'checkout-only'
            ? "archive script didn't run because only the deleted checkout's orca.yaml has it and the project root has no orca.yaml; save it in Project Settings › Hooks in Orca to run it before the next removal."
            : "archive script didn't run; pass --run-hooks to run it, or run it manually from the repository."
    console.error(`warning: ${message}`)
  }
  // A waived archive failure must remain visible after the checkout is deleted.
  if (result.archiveHookOverride) {
    console.error(`warning: ${formatArchiveHookOverride(result.archiveHookOverride)}`)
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
