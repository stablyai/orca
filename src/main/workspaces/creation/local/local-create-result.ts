import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { StaleWorktreeBase } from '#shared/worktree/base-refs/stale-worktree-base'
import type { Worktree } from '../../../../shared/worktree/types'
import { attachExpectedSetupAutoCloseToken } from '../../../runtime/workspaces/startup/setup-launch-sequencing'
import type { LocalWorktreeCheckout } from '../worktree-create-checkout'
import type { MaterializedTaskFolder } from '../worktree-create-task-folder'
import type { LocalCreateBase } from './local-create-base'
import type { LocalWorktreeCreate } from './local-create-context'
import type { PreparedLocalSetup } from './local-create-setup'
import { appendWorktreeCreateWarning, type StagedStartupResult } from './local-create-terminals'

export function buildLocalCreateResult(
  { args, runtime, timing }: LocalWorktreeCreate,
  created: {
    worktree: Worktree
    lineage: Pick<CreateWorktreeResult, 'lineage' | 'crossStoreLineage'> & {
      workspaceLineage: CreateWorktreeResult['workspaceLineage']
    }
    addResult: LocalWorktreeCheckout['addResult']
    baseFallback: LocalCreateBase['baseFallback']
    staleBase: StaleWorktreeBase | undefined
    taskFolder: MaterializedTaskFolder | null
    includeCopyWarning: string | undefined
    preparedSetup: PreparedLocalSetup
    stagedStartup: StagedStartupResult
  }
): CreateWorktreeResult {
  const { addResult, baseFallback, stagedStartup } = created
  const { lineage, workspaceLineage, crossStoreLineage } = created.lineage
  const { setup, defaultTabs, trustMismatch } = created.preparedSetup
  const warning = [
    created.staleBase?.message,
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
          ...(stagedStartup.activationSetup || (setup && !stagedStartup.didSpawnSetup)
            ? {
                setup: attachExpectedSetupAutoCloseToken(
                  runtime.parts.workspaceCreation,
                  created.worktree.id,
                  stagedStartup.activationSetup ?? setup
                )
              }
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
    ...(created.staleBase ? { staleBase: created.staleBase } : {}),
    ...(baseFallback ? { baseFallback } : {}),
    ...(trustMismatch ? { setupTrustMismatch: trustMismatch } : {}),
    ...(warning ? { warning } : {}),
    timing: timing.finish()
  }
}
