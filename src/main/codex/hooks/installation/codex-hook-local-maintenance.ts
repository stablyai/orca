import { readRawTextFile } from '../../../filesystem/atomic-text-write-async'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getConfigPath } from '../definitions/codex-hook-definition'
import { stripCodexManagedHooksFromHome } from './codex-hook-managed-strip'
import { cleanupLegacyManagedHookRepresentations } from '../reconciliation/codex-hook-legacy-cleanup'
import { finishCodexHookPass, runCodexHookPassEffectsOffMain } from './codex-hook-pass-off-main'
import type { CodexLaunchConfigPreparation } from './codex-hook-launch-preparation'
import { removeRealHomeCodexHookForOptOut } from '../reconciliation/codex-real-home-hook-install'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'

export async function refreshCodexRuntimeUserHooksExclusively(
  runtimeHomePath: string,
  getStatus: (runtimeHomePath: string) => Promise<AgentHookInstallStatus>,
  onComplete?: () => void,
  configPreparation?: CodexLaunchConfigPreparation
): Promise<AgentHookInstallStatus> {
  const effects = await runCodexHookPassEffectsOffMain(
    { mode: 'refresh', runtimeHomePath },
    configPreparation
  )
  return finishCodexHookPass(runtimeHomePath, effects, getStatus, onComplete)
}

export async function removeCodexHooksExclusively(
  codexHashes: readonly CodexHookHashes[],
  getStatus: () => Promise<AgentHookInstallStatus>
): Promise<AgentHookInstallStatus> {
  const configPath = getConfigPath()
  const runtimeHome = resolveOrcaManagedCodexHomePath()
  let stripped: boolean
  try {
    if ((await readRawTextFile(configPath).catch(() => null)) !== null) {
      // Rebuild first to move user approvals back from slots shifted by Orca's group.
      await refreshCodexRuntimeUserHooksExclusively(runtimeHome, getStatus)
    }
    // Rebuild leaves runtime hooks untouched when system hooks are unreadable.
    stripped = await stripCodexManagedHooksFromHome(runtimeHome, codexHashes)
  } finally {
    // Shared real-home cleanup still runs if the runtime file or worker is unavailable.
    await removeRealHomeCodexHookForOptOut(codexHashes)
    await cleanupLegacyManagedHookRepresentations()
  }
  if (!stripped) {
    return {
      agent: 'codex',
      state: 'error',
      configPath,
      managedHooksPresent: false,
      detail: 'Could not parse Codex hooks.json'
    }
  }

  return getStatus()
}
