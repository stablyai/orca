import { translate } from '@/i18n/i18n'
import { openSetupScriptSettings } from '@/components/sidebar/setup-script-prompts/open-setup-script-settings'
import { ensureHooksApproved } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { findHookRepo } from '@/runtime/repo-hooks/hook-owner-resolution'
import { showHookSkippedWarningToast } from '@/runtime/repo-hooks/hook-skipped-warning-toast'
import type { HookTrustApproval } from '@/runtime/repo-hooks/hook-script-confirmation'
import type { AppState } from '@/store/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { resolveHookCommandSourcePolicy } from '../../../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'

/** True only when a local archive script is saved and not excluded by `shared-only` source policy. */
export function hasEffectiveLocalArchiveScript(
  hookSettings: WorkspaceHookOwner['hookSettings']
): boolean {
  const localArchive = hookSettings?.scripts?.archive?.trim()
  if (!localArchive) {
    return false
  }
  return (
    resolveHookCommandSourcePolicy(hookSettings?.commandSourcePolicy, {
      hasLocalScript: true
    }) !== 'shared-only'
  )
}

export type ArchiveHookWarningInput = {
  forgetLocalOnly: boolean
  archiveApproval: HookTrustApproval
  removalResult:
    | Pick<
        RemoveWorktreeResult,
        'archiveHookOverride' | 'archiveHookRan' | 'archiveHookSkipped' | 'warning'
      >
    | undefined
  /** Fallback when an older host omits archiveHookSkipped/warning while a local archive script exists. */
  hasLocalArchiveScript?: boolean
  /** True when the remote host predates archive hook support for this workspace kind. */
  hostUnsupported?: boolean
  onOpenProjectHooks?: () => void
}

export type ArchiveHookWarningCopy = {
  message: string
  description: string
}

export function resolveArchiveHookWarningCopy(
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
      description: translate(
        'worktree.archiveWarning.manualHowToRun',
        'Run the archive script manually from the repository, or check Project Settings › Hooks.'
      )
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

  const hostReportedSkipped =
    input.removalResult?.archiveHookSkipped !== undefined ||
    (typeof input.removalResult?.warning === 'string' &&
      input.removalResult.warning.includes('archive hook skipped'))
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
          "Archive script didn't run: orca.yaml wasn't approved."
        ),
        description: translate(
          'worktree.archiveWarning.reviewHowToRun',
          'Review it in Project Settings › Hooks, or run the archive script manually from the repository.'
        )
      }
    }
    if (input.archiveApproval.skipReason === 'inspection-failed') {
      return {
        message: translate(
          'worktree.archiveWarning.trustCheckFailed',
          "Archive script didn't run: Orca couldn't verify orca.yaml trust before deletion."
        ),
        description: translate(
          'worktree.archiveWarning.manualHowToRun',
          'Run the archive script manually from the repository, or check Project Settings › Hooks.'
        )
      }
    }
    return {
      message: translate(
        'worktree.archiveWarning.undecided',
        "Archive script didn't run: hook approval wasn't finished before deletion."
      ),
      description: translate(
        'worktree.archiveWarning.reviewHowToRun',
        'Review it in Project Settings › Hooks, or run the archive script manually from the repository.'
      )
    }
  }

  return {
    message: translate(
      'worktree.archiveWarning.notAttempted',
      "Archive script didn't run: it wasn't attempted during deletion."
    ),
    description: translate(
      'worktree.archiveWarning.manualHowToRun',
      'Run the archive script manually from the repository, or check Project Settings › Hooks.'
    )
  }
}

export function buildOpenProjectHooksAction(
  getState: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined
): (() => void) | undefined {
  if (!repoId || repoId.startsWith('group:')) {
    return undefined
  }
  const state = getState()
  if (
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

export async function prepareWorktreeArchiveHookRemoval(
  get: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined,
  forgetLocalOnly: boolean,
  runtimeEnvironmentId?: string | null
): Promise<{
  skipArchive: boolean
  warn: (
    removalResult:
      | Pick<
          RemoveWorktreeResult,
          'archiveHookOverride' | 'archiveHookRan' | 'archiveHookSkipped' | 'warning'
        >
      | undefined
  ) => boolean
}> {
  const archiveApproval: HookTrustApproval = forgetLocalOnly
    ? { decision: 'skip' }
    : await ensureHooksApproved(get, repoId, 'archive', hostId, runtimeEnvironmentId)
  return {
    skipArchive: archiveApproval.decision === 'skip',
    warn: (removalResult) => {
      const repo = findHookRepo(get(), repoId, hostId)
      return warnIfArchiveHookDidNotRun({
        forgetLocalOnly,
        archiveApproval,
        removalResult,
        hasLocalArchiveScript: hasEffectiveLocalArchiveScript(repo?.hookSettings),
        onOpenProjectHooks: buildOpenProjectHooksAction(get, repoId, hostId)
      })
    }
  }
}

export function warnIfArchiveHookDidNotRun(input: ArchiveHookWarningInput): boolean {
  const copy = resolveArchiveHookWarningCopy(input)
  if (!copy) {
    return false
  }
  showHookSkippedWarningToast({
    message: copy.message,
    description: copy.description,
    ...(input.onOpenProjectHooks
      ? {
          action: {
            label: translate('worktree.archiveWarning.openSettings', 'Project settings'),
            onClick: input.onOpenProjectHooks
          }
        }
      : {})
  })
  return true
}
