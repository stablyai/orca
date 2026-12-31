import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { basename } from '@/lib/path'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { worktreeGitCopyHostId } from '@/lib/workspace/ownership/worktree-git-copy'
import { getExecutionHostLabel, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { selectWorktreeAgentActivitySummary } from '@/store/slices/agent-status/projection/worktree-agent-activity-summary'
import { blocksBranchSwitch } from '#shared/git/branch-switch-target'
import { BranchPicker } from './BranchPicker'
import { useWorkspaceCopyStatus } from './use-workspace-copy-status'

type WorkspaceBranchPickerProps = {
  worktreeId: string
  worktreePath: string
  hostId: ExecutionHostId
  repoId: string
  target: RuntimeClientTarget
  branch: string
  /** Set while this chat's own agent works, also when its status row names another workspace. */
  agentNotice?: string
  trigger?: ReactNode
  /** Reads status when the picker opens; polling already covers the selected workspace. */
  refreshOnOpen?: boolean
  showCopyBranch?: boolean
  /** Runs after every landed switch. */
  onLanded: () => void
}

/** Caches by list identity and selects only the name, so other hosts' edits re-render nothing. */
function createEnvironmentNameSelector(environmentId: string | null) {
  let source: AppState['runtimeEnvironments'] | undefined
  let name: string | undefined
  return (environments: AppState['runtimeEnvironments']): string | undefined => {
    if (!environmentId) {
      return undefined
    }
    if (environments !== source) {
      source = environments
      name = source.find((host) => host.id === environmentId)?.name
    }
    return name
  }
}

/** One workspace's branch picker; every surface that switches branches in place renders this. */
export function WorkspaceBranchPicker({
  worktreeId,
  worktreePath,
  hostId,
  repoId,
  target,
  branch,
  agentNotice,
  trigger,
  refreshOnOpen = false,
  showCopyBranch,
  onLanded
}: WorkspaceBranchPickerProps) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { statusKnown, statusTruncated, statusReadError, conflictOperation, entries } =
    useWorkspaceCopyStatus({
      worktreeId,
      worktreePath,
      hostId,
      open,
      refreshOnOpen
    })
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const selectEnvironmentName = useMemo(
    () => createEnvironmentNameSelector(environmentId),
    [environmentId]
  )
  const environmentName = useAppStoreKey('runtimeEnvironments', selectEnvironmentName)
  const workspaceAgentWorking = useAppStateValue(
    (state) => selectWorktreeAgentActivitySummary(state, worktreeId).hasLiveWorking
  )
  const agentWorking = workspaceAgentWorking || agentNotice !== undefined
  const canCheckChanges = statusKnown && !statusReadError && conflictOperation === 'unknown'
  const changedCount = useMemo(
    () =>
      canCheckChanges && !statusTruncated
        ? new Set(entries.filter(blocksBranchSwitch).map((entry) => entry.path)).size
        : 0,
    [canCheckChanges, statusTruncated, entries]
  )
  const showDirtyBlocker = canCheckChanges && (statusTruncated || changedCount > 0)
  const hostLabel = environmentName ?? getExecutionHostLabel(hostId)
  // Worktree ids repeat across hosts, so a remote copy is named with its host.
  const workspaceLabel =
    hostId === 'local' ? basename(worktreePath) : `${basename(worktreePath)} (${hostLabel})`
  const onSwitched = useCallback(
    (message?: string) => {
      if (message) {
        // The switch can land after the user moved on; name the workspace it happened in.
        const state = useAppStore.getState()
        const selected =
          state.activeWorktreeId === worktreeId &&
          worktreeGitCopyHostId(state, worktreeId) === hostId
        if (selected) {
          toast.warning(message, { duration: 15000 })
        } else {
          toast.warning(
            translate('sourceControl.branchPicker.switchedIn', 'In {{workspace}}', {
              workspace: workspaceLabel
            }),
            { description: message, duration: 15000 }
          )
        }
      }
      onLanded()
    },
    [worktreeId, hostId, workspaceLabel, onLanded]
  )
  // Checking out moves HEAD under the agent, so creating a branch waits too; the host re-checks on switch.
  const blocker = agentWorking
    ? (agentNotice ?? t('sourceControl.branchPicker.agentWorking', 'Wait for the agent to finish.'))
    : statusReadError
      ? t(
          'sourceControl.branchPicker.statusFailed',
          "Orca couldn't read this checkout's changes. Refresh Source Control before switching."
        )
      : !statusKnown
        ? t(
            'sourceControl.branchPicker.statusUnknown',
            'Read this checkout’s changes before switching.'
          )
        : conflictOperation !== 'unknown'
          ? t(
              'sourceControl.branchPicker.conflict',
              'Finish or abort the {{operation}} before switching branches.',
              { operation: conflictOperation }
            )
          : statusTruncated
            ? t(
                'sourceControl.branchPicker.statusTruncated',
                'Orca found too many changes to check them all. Commit or stash some changes before switching branches.'
              )
            : changedCount > 0
              ? t(
                  'sourceControl.branchPicker.dirty',
                  'Commit or discard {{count}} changed files before switching branches.',
                  {
                    count: changedCount,
                    defaultValue_one:
                      'Commit or discard {{count}} changed file before switching branches.'
                  }
                )
              : null
  return (
    <BranchPicker
      key={`${hostId}:${worktreeId}`}
      branch={branch}
      blocker={blocker}
      dirtyOnlyBlocker={showDirtyBlocker && !agentWorking}
      trigger={trigger}
      onOpenChange={setOpen}
      showCopyBranch={showCopyBranch}
      context={{ target, worktreeId, worktreePath }}
      repoId={repoId}
      hostLabel={hostLabel}
      workspaceLabel={workspaceLabel}
      onSwitched={onSwitched}
    />
  )
}
