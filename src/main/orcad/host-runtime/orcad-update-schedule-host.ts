import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { resolveHostOwnedSetting } from '#shared/settings/host-owned-settings'
import { resolveAutomaticUpdateMode } from '#shared/updater/automatic-update-mode'
import { normalizeUpdateDelayDays } from '#shared/updater/update-delay'
import type { Store } from '../../persistence/loading-store/store'
import { startRemoteServerUpdateSchedule } from '../../runtime/hosts/management/remote-server-updater'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { hasAutomaticInstallBlockingWork } from '../../updater/lifecycle/automatic-install-blocking-work'
import { chatMoveInstallHeld } from '../../updater/lifecycle/chat-move-install-hold'
import { isOrcadBackgroundJobRunning } from './orcad-schedulers'

/** Lets a server with no window keep itself updated, restarting only while nothing runs on it. */
export function startOrcadUpdateSchedule(
  runtime: OrcaRuntimeService,
  store: Store,
  agentStatuses: () => readonly { state: string; receivedAt: number }[]
): void {
  const mode = () => resolveAutomaticUpdateMode(store.getSettings())
  const hasWork = (): boolean =>
    hasAutomaticInstallBlockingWork() ||
    chatMoveInstallHeld() ||
    isOrcadBackgroundJobRunning(runtime, store) ||
    // Terminal agents outlive a restart, but one at work would lose its connection to Orca meanwhile.
    agentStatuses().some(
      (row) => row.state === 'working' && Date.now() - row.receivedAt <= AGENT_STATUS_STALE_AFTER_MS
    )
  startRemoteServerUpdateSchedule({
    checksEnabled: () => mode() !== 'off',
    installsEnabled: () =>
      mode() === 'auto' && resolveHostOwnedSetting(store.getSettings(), 'serverAutomaticUpdates'),
    delayDays: () => normalizeUpdateDelayDays(store.getSettings().updateDelayDays),
    hasWork,
    isQuiet: async () =>
      !hasWork() &&
      !((await runtime.parts.browser.getEmulatorBridge()?.hasLiveManagedSessions()) ?? false)
  })
}
