import { access } from 'node:fs/promises'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getConfigPath } from '../definitions/codex-hook-definition'
import { runCodexHookFileTaskOffMain } from '../../trust/project-trust/codex-project-trust-worker-client'
import {
  cleanupLegacyManagedHookRepresentations,
  removeRealHomeCodexHookForOptOut
} from '../reconciliation/codex-hook-reconciliation-files'
import { finishCodexHookPass, runCodexHookPassEffectsOffMain } from './codex-hook-pass-off-main'
import type { CodexLaunchConfigPreparation } from './codex-hook-launch-preparation'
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
  const homePath = resolveOrcaManagedCodexHomePath()
  const configPath = getConfigPath(homePath)
  if (
    await access(configPath).then(
      () => true,
      () => false
    )
  ) {
    // Rebuild first to move user approvals back from slots shifted by Orca's group.
    await refreshCodexRuntimeUserHooksExclusively(homePath, getStatus)
  }
  // Rebuild leaves runtime hooks untouched when system hooks are unreadable, so strip them here too.
  if (
    !(await runCodexHookFileTaskOffMain({ kind: 'stripManaged', homePath, hashes: codexHashes }))
  ) {
    // A malformed runtime file must not strand real-home or legacy hooks after disabling.
    await removeRealHomeCodexHookForOptOut(codexHashes)
    await cleanupLegacyManagedHookRepresentations()
    return {
      agent: 'codex',
      state: 'error',
      configPath,
      managedHooksPresent: false,
      detail: 'Could not parse Codex hooks.json'
    }
  }

  // Shared real-home hooks may be removed only on explicit opt-out.
  await removeRealHomeCodexHookForOptOut(codexHashes)
  await cleanupLegacyManagedHookRepresentations()

  return getStatus()
}
