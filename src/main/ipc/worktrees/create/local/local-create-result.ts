import type { CreateWorktreeResult } from '../../../../../shared/worktree/create-types'
import type { ManualOrderRankUpdate } from '../../../../../shared/worktree/metadata/created-worktree-manual-order'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { LocalWorktreeCheckout } from '../../../../workspaces/creation/worktree-create-checkout'
import type { MaterializedTaskFolder } from '../../../../workspaces/creation/worktree-create-task-folder'
import type { LocalCreateBase } from './local-create-base'
import type { LocalWorktreeCreate } from './local-create-context'
import type { PreparedLocalSetup } from './local-create-setup'
import { appendWorktreeCreateWarning, type StagedStartupResult } from './local-create-terminals'

export function buildLocalCreateResult(
  { args, timing }: LocalWorktreeCreate,
  created: {
    worktree: Worktree
    lineage: Pick<CreateWorktreeResult, 'lineage' | 'crossStoreLineage'> & {
      workspaceLineage: CreateWorktreeResult['workspaceLineage']
    }
    addResult: LocalWorktreeCheckout['addResult']
    baseFallback: LocalCreateBase['baseFallback']
    staleBaseWarning: string | undefined
    taskFolder: MaterializedTaskFolder | null
    includeCopyWarning: string | undefined
    preparedSetup: PreparedLocalSetup
    stagedStartup: StagedStartupResult
    companionManualOrderUpdates?: readonly ManualOrderRankUpdate[]
  }
): CreateWorktreeResult {
  const { addResult, baseFallback, stagedStartup } = created
  const { lineage, workspaceLineage, crossStoreLineage } = created.lineage
  const { setup, defaultTabs, trustMismatch } = created.preparedSetup
  const warning = [
    created.staleBaseWarning,
    created.taskFolder?.staleBaseWarning,
    created.includeCopyWarning,
    ...created.preparedSetup.companionWarnings,
    addResult.upstreamWarning,
    created.preparedSetup.approvalWarning,
    stagedStartup.warning
  ]
    .filter((text): text is string => Boolean(text))
    .reduce<string | undefined>(appendWorktreeCreateWarning, undefined)
  return {
    worktree: {
      ...created.worktree,
      workspaceLineage,
      ...(lineage ? { lineage, parentWorktreeId: lineage.parentWorktreeId } : {})
    },
    ...(lineage ? { lineage } : {}),
    ...(workspaceLineage ? { workspaceLineage } : {}),
    ...(crossStoreLineage ? { crossStoreLineage } : {}),
    // Automation terminals are host-provisioned, so return none for renderer launch.
    ...(args.automationProvenance
      ? {}
      : {
          ...(stagedStartup.activationSetup
            ? { setup: stagedStartup.activationSetup }
            : setup && !stagedStartup.didSpawnSetup
              ? { setup }
              : {}),
          ...(defaultTabs ? { defaultTabs } : {})
        }),
    ...(addResult.localBaseRefRefresh
      ? { localBaseRefRefresh: addResult.localBaseRefRefresh }
      : {}),
    ...(addResult.localBaseRefUpdateSuggestion
      ? { localBaseRefUpdateSuggestion: addResult.localBaseRefUpdateSuggestion }
      : {}),
    ...(stagedStartup.startupTerminal ? { startupTerminal: stagedStartup.startupTerminal } : {}),
    ...(baseFallback ? { baseFallback } : {}),
    ...(trustMismatch ? { setupTrustMismatch: trustMismatch } : {}),
    ...(warning ? { warning } : {}),
    ...(created.companionManualOrderUpdates && created.companionManualOrderUpdates.length > 0
      ? { companionManualOrderUpdates: created.companionManualOrderUpdates }
      : {}),
    timing: timing.finish()
  }
}
