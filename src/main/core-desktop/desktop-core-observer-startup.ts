import { join } from 'node:path'
import type { DesktopCore } from './desktop-core'
import type { Store } from '../persistence/loading-store/store'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { installHookStatusSessionTabsRepublish } from '../agent-hooks/runtime/hook-status-session-tabs-republish'
import { startCodaSessionTitleWatcher } from '../coda/session-title-bridge'
import { installRepoMaintenanceIdleGate } from '../workspaces/catalog/repo-maintenance-idle-gate'
import { recoverPendingSkillTransactionsLazy } from '../skills/transaction-state/lazy-skill-transaction-startup-recovery'
import { initCohortClassifier } from '../telemetry/cohort-classifier'
import { initOnboardingCohortClassifier } from '../telemetry/onboarding-cohort-classifier'
import { StatsCollector } from '../stats/collector'
import { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'
import { feedAgentSessionStats } from '../stats/agent-session-stats-feed'
import { feedPRRefreshStats } from '../stats/pr-refresh-stats-feed'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import type { DesktopCoreNative } from './desktop-core-composition'

/** Starts the core's startup observers and usage backends, in wiring order. */
export function startCoreObservers(
  core: DesktopCore,
  store: Store,
  deps: { native: DesktopCoreNative; paths: { userData: string } }
): void {
  const { native, paths } = deps
  core.uninstallRepoMaintenanceIdleGate = installRepoMaintenanceIdleGate({
    isQuitting: native.isQuitting,
    getWorkingAgentCount: native.getWorkingAgentCount
  })
  core.uninstallHookStatusRepublish = installHookStatusSessionTabsRepublish(
    agentHookServer,
    () => core.runtime
  )
  const skillTransactionRecovery = recoverPendingSkillTransactionsLazy(
    join(paths.userData, 'skill-installs')
  )
  core.skillTransactionRecovery = skillTransactionRecovery
  void skillTransactionRecovery
    .then((result) => {
      if (result.scanned || result.failures.length || result.truncated) {
        console.info('[skills] startup transaction recovery:', {
          scanned: result.scanned,
          recovered: result.recovered,
          failures: result.failures.map((failure) => failure.code),
          truncated: result.truncated
        })
      }
    })
    .catch((error) => console.warn('[skills] startup transaction recovery failed:', error))
  // Hydrate repo count before IPC/window tracking; cohort classification reads it synchronously.
  initCohortClassifier(store)
  initOnboardingCohortClassifier(store)
  // Coda -> Orca: live renames from Coda's /rename extension update the workspace label.
  core.uninstallCodaSessionTitleWatcher = startCodaSessionTitleWatcher({
    getProviderSessionSourceRowsForSessionId: (sessionId) =>
      agentHookServer.getProviderSessionSourceRowsForSessionId(sessionId),
    getWorktreeMeta: (worktreeId) => store.getWorktreeMeta(worktreeId),
    setWorktreeMeta: (target, meta) => store.setWorktreeMeta(target, meta),
    notifyWorktreesChanged: (repoId) =>
      core.runtime?.notifyWorktreesChangedForRemoteClients(repoId),
    getFolderWorkspace: (folderWorkspaceId) => store.getFolderWorkspace?.(folderWorkspaceId),
    updateFolderWorkspace: (folderWorkspaceId, meta) =>
      store.updateFolderWorkspace?.(folderWorkspaceId, meta),
    notifyFolderWorkspaceChanged: () => core.runtime?.notifyFolderWorkspaceChanged(),
    logger: { warn: (message, meta) => console.warn('[coda-title-bridge]', message, meta ?? '') }
  })
  core.stats = new StatsCollector()
  feedAgentSessionStats(core.stats, agentHookServer)
  feedPRRefreshStats(core.stats, () => store.getRepos())
  const usageWorktrees = new UsageWorktreeHistory(
    store,
    join(getCanonicalUserDataPath(), 'orca-usage-worktree-history.json')
  )
  core.usageWorktreeHistory = usageWorktrees
  const usage = native.startUsageBackend(usageWorktrees)
  core.claudeUsage = usage.claudeUsage
  core.codexUsage = usage.codexUsage
}
