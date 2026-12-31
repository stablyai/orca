import { translate } from '@/i18n/i18n'
import { openSetupScriptSettings } from '@/components/sidebar/setup-script-prompts/open-setup-script-settings'
import {
  ensureHooksApproved,
  reviewOrcaYamlApproval
} from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { findHookRepo } from '@/runtime/repo-hooks/hook-owner-resolution'
import {
  showHookSkippedWarningToast,
  showOrcaYamlReviewInspectionError,
  type HookTrustApproval
} from '@/runtime/repo-hooks/hook-script-confirmation'
import type { AppState } from '@/store/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { resolveHookCommandSourcePolicy } from '#shared/workspace-setup/hooks/hook-command-source-policy'
import {
  isProjectGroupHookTrustKey,
  type WorkspaceHookOwner
} from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { getArchiveHookChangedKeptError } from './archive-hook-changed-retry'

type ArchiveRemovalResult = Pick<
  RemoveWorktreeResult,
  'archiveHookOverride' | 'archiveHookRan' | 'archiveHookSkipped' | 'warning'
>

/** True only when a local archive script is saved and not excluded by `shared-only` source policy. */
export function hasEffectiveLocalArchiveScript(
  hookSettings: WorkspaceHookOwner['hookSettings']
): boolean {
  const localArchive = hookSettings?.scripts?.archive?.trim()
  return Boolean(
    localArchive &&
    resolveHookCommandSourcePolicy(hookSettings?.commandSourcePolicy, {
      hasLocalScript: true
    }) !== 'shared-only'
  )
}

export type ArchiveHookWarningInput = {
  forgetLocalOnly: boolean
  archiveApproval: HookTrustApproval
  removalResult: ArchiveRemovalResult | undefined
  hasLocalArchiveScript?: boolean
  hostUnsupported?: boolean
  onOpenProjectHooks?: () => void
  onReviewAndApprove?: () => void
}

type ArchiveHookWarningCopy = { message: string; description: string }

const manualHowToRun = (): string =>
  translate(
    'worktree.archiveWarning.manualHowToRun',
    'Run the archive script manually from the repository, or check Project Settings › Hooks.'
  )

const reviewHowToRun = (): string =>
  translate(
    'worktree.archiveWarning.reviewHowToRun',
    'Review it in Project Settings › Hooks, or run the archive script manually from the repository.'
  )

function resolveArchiveHookWarningCopy(
  input: Omit<ArchiveHookWarningInput, 'onOpenProjectHooks'>
): ArchiveHookWarningCopy | null {
  if (input.forgetLocalOnly || input.removalResult?.archiveHookRan === true) {
    return null
  }
  const override = input.removalResult?.archiveHookOverride
  if (override) {
    if (override.outcome === 'exited' && typeof override.exitCode === 'number') {
      return {
        message: translate(
          'worktree.archiveWarning.failedExited',
          'Archive script failed (exit {{exitCode}}) before deletion.',
          { exitCode: override.exitCode }
        ),
        description: translate(
          'worktree.archiveWarning.failedHowToRun',
          'Deletion continued anyway. Run the archive script manually from the repository, or check Project Settings › Hooks.'
        )
      }
    }
    return {
      message: translate(
        'worktree.archiveWarning.failedToStart',
        "Archive script didn't run: it failed to start or finish before deletion."
      ),
      description: manualHowToRun()
    }
  }
  if (input.removalResult?.archiveHookSkipped?.reason === 'checkout-missing') {
    return {
      message: translate(
        'worktree.archiveWarning.checkoutMissing',
        "Archive script didn't run: the worktree checkout was already missing."
      ),
      description: translate(
        'worktree.archiveWarning.checkoutMissingHowToRun',
        'Run the archive script manually from the repository if cleanup is still needed.'
      )
    }
  }
  if (input.removalResult?.archiveHookSkipped?.reason === 'checkout-only') {
    return {
      message: translate(
        'worktree.archiveWarning.checkoutOnly',
        "Archive script didn't run: only the deleted checkout's orca.yaml had it."
      ),
      description: translate(
        'worktree.archiveWarning.checkoutOnlyHowToRun',
        'Save the same command in Project Settings › Hooks to run it before the next deletion.'
      )
    }
  }
  const hostReportedSkipped =
    input.removalResult?.archiveHookSkipped !== undefined ||
    Boolean(input.removalResult?.warning?.includes('archive hook skipped'))
  const hasKnownArchiveScript =
    hostReportedSkipped ||
    (input.archiveApproval.decision === 'skip' &&
      (input.archiveApproval.hasSharedScript === true || input.hasLocalArchiveScript === true)) ||
    (input.hostUnsupported === true && input.hasLocalArchiveScript === true)
  if (!hasKnownArchiveScript) {
    return null
  }
  if (input.hostUnsupported) {
    return {
      message: translate(
        'worktree.archiveWarning.hostUnsupported',
        "Archive script didn't run: the workspace host needs an update to run archive scripts."
      ),
      description: translate(
        'worktree.archiveWarning.hostUnsupportedHowToRun',
        'Update Orca on the workspace host, or run the archive script manually from the repository.'
      )
    }
  }
  if (input.archiveApproval.decision === 'skip') {
    if (input.archiveApproval.skipReason === 'declined') {
      return {
        message: translate(
          'worktree.archiveWarning.unapproved',
          "Archive script didn't run: orca.yaml hasn't been approved."
        ),
        description: input.onReviewAndApprove
          ? translate(
              'worktree.archiveWarning.orManualHowToRun',
              'Or run the archive script manually from the repository.'
            )
          : reviewHowToRun()
      }
    }
    if (input.archiveApproval.skipReason === 'inspection-failed') {
      return {
        message: translate(
          'worktree.archiveWarning.trustCheckFailed',
          "Archive script didn't run: Orca couldn't verify orca.yaml trust before deletion."
        ),
        description: manualHowToRun()
      }
    }
    return {
      message: translate(
        'worktree.archiveWarning.undecided',
        "Archive script didn't run: hook approval wasn't finished before deletion."
      ),
      description: reviewHowToRun()
    }
  }
  return {
    message: translate(
      'worktree.archiveWarning.notAttempted',
      "Archive script didn't run: it wasn't attempted during deletion."
    ),
    description: manualHowToRun()
  }
}

function buildOpenProjectHooksAction(
  getState: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined
): (() => void) | undefined {
  const state = getState()
  if (
    !repoId ||
    repoId.startsWith('group:') ||
    typeof state.openSettingsPage !== 'function' ||
    typeof state.openSettingsTarget !== 'function' ||
    typeof state.setSettingsSearchQuery !== 'function'
  ) {
    return undefined
  }
  return () => {
    const current = getState()
    openSetupScriptSettings({
      repoId,
      hostId: hostId ?? LOCAL_EXECUTION_HOST_ID,
      setSettingsSearchQuery: current.setSettingsSearchQuery,
      openSettingsTarget: current.openSettingsTarget,
      openSettingsPage: current.openSettingsPage
    })
  }
}

function buildReviewAndApproveAction(
  getState: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined,
  runtimeEnvironmentId?: string | null
): (() => void) | undefined {
  if (!repoId || repoId.startsWith('group:') || isProjectGroupHookTrustKey(repoId)) {
    return undefined
  }
  return () => {
    void reviewOrcaYamlApproval(
      getState,
      repoId,
      'archive',
      hostId,
      'deleted-archive',
      runtimeEnvironmentId
    ).then(
      (result) => {
        if (result.decision === 'skip' && result.skipReason === 'inspection-failed') {
          showOrcaYamlReviewInspectionError()
        }
      },
      (error: unknown) => {
        console.error('Failed to review archive script approval:', error)
        showOrcaYamlReviewInspectionError()
      }
    )
  }
}

export async function prepareWorktreeArchiveHookRemoval(
  get: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined,
  forgetLocalOnly: boolean,
  runtimeEnvironmentId?: string | null,
  /** The host refused the script approved before: ask about the new one. */
  changedSinceApproval = false
): Promise<{
  skipArchive: boolean
  approvedArchiveHash: string | undefined
  warn: (removalResult: ArchiveRemovalResult | undefined) => boolean
}> {
  const archiveApproval: HookTrustApproval = forgetLocalOnly
    ? { decision: 'skip' }
    : changedSinceApproval
      ? await reviewOrcaYamlApproval(
          get,
          repoId,
          'archive',
          hostId,
          'changed-archive',
          runtimeEnvironmentId
        )
      : await ensureHooksApproved(get, repoId, 'archive', hostId, runtimeEnvironmentId)
  // Only "Don't run" deletes without the new script; an unanswered question keeps the workspace.
  if (
    changedSinceApproval &&
    archiveApproval.decision === 'skip' &&
    (archiveApproval.skipReason !== 'declined' || archiveApproval.dismissed)
  ) {
    throw new Error(getArchiveHookChangedKeptError())
  }
  return {
    skipArchive: archiveApproval.decision === 'skip',
    // Whole-project trust covers later versions too, so there is nothing to compare.
    approvedArchiveHash: archiveApproval.repoWideTrusted
      ? undefined
      : archiveApproval.approvedContentHash,
    warn: (removalResult) => {
      const repo = findHookRepo(get(), repoId, hostId)
      return warnIfArchiveHookDidNotRun({
        forgetLocalOnly,
        archiveApproval,
        removalResult,
        hasLocalArchiveScript: hasEffectiveLocalArchiveScript(repo?.hookSettings),
        onOpenProjectHooks: buildOpenProjectHooksAction(get, repoId, hostId),
        onReviewAndApprove: buildReviewAndApproveAction(get, repoId, hostId, runtimeEnvironmentId)
      })
    }
  }
}

export function warnIfArchiveHookDidNotRun(input: ArchiveHookWarningInput): boolean {
  const showReviewAction =
    !input.removalResult?.archiveHookOverride &&
    input.removalResult?.archiveHookSkipped?.reason !== 'checkout-missing' &&
    !input.hostUnsupported &&
    input.archiveApproval.decision === 'skip' &&
    input.archiveApproval.skipReason === 'declined' &&
    Boolean(input.onReviewAndApprove)
  const copy = resolveArchiveHookWarningCopy({
    ...input,
    onReviewAndApprove: showReviewAction ? input.onReviewAndApprove : undefined
  })
  if (!copy) {
    return false
  }
  const openSettingsAction = input.onOpenProjectHooks
    ? {
        label: translate('worktree.archiveWarning.openSettings', 'Project settings'),
        onClick: input.onOpenProjectHooks
      }
    : undefined
  showHookSkippedWarningToast({
    ...copy,
    ...(showReviewAction && input.onReviewAndApprove
      ? {
          action: {
            label: translate('worktree.archiveWarning.reviewAndApprove', 'Review & approve'),
            onClick: input.onReviewAndApprove
          },
          ...(openSettingsAction ? { secondaryAction: openSettingsAction } : {})
        }
      : openSettingsAction
        ? { action: openSettingsAction }
        : {})
  })
  return true
}
