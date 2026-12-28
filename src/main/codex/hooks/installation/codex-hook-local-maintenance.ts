import type { CodexHookAccountHomes } from '../reconciliation/codex-hook-reconcile'
import { getInPlaceCodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import { getRealHomeHooksJsonPath } from '../reconciliation/codex-real-home-hooks-json'
import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { readEveryKnownCodexHookHashesAsync } from '../../trust/hooks/codex-hook-hash-lookup'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import { readFile } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  createManagedCommandMatcher,
  stripManagedHookEntries,
  hookDefinitionHasManagedCommand
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  hooksJsonErrorStatus,
  parseHooksJson
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import { existsSync } from 'node:fs'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getConfigPath } from '../definitions/codex-hook-definition'
import { stripCodexManagedHookEffects } from './codex-hook-managed-strip'
import { cleanupLegacyManagedHookRepresentations } from '../reconciliation/codex-hook-legacy-cleanup'
import { finishCodexHookPass, runCodexHookPassEffectsOffMain } from './codex-hook-pass-off-main'
import type { CodexLaunchConfigPreparation } from './codex-hook-launch-preparation'
import { removeRealHomeCodexHookForOptOut } from '../reconciliation/codex-real-home-hook-install'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { getOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'

export async function refreshCodexRuntimeUserHooksExclusively(
  runtimeHomePath: string,
  getStatus: (runtimeHomePath: string) => AgentHookInstallStatus,
  onComplete?: () => void,
  configPreparation?: CodexLaunchConfigPreparation,
  preserveStatus = false
): Promise<AgentHookInstallStatus> {
  const effects = await runCodexHookPassEffectsOffMain(
    { mode: 'refresh', runtimeHomePath, launch: !!configPreparation, preserveStatus },
    configPreparation
  )
  if (preserveStatus) {
    // A user-only mirror must not migrate or remove status entries in any other home.
    if (effects.kind === 'status') {
      return effects.status
    }
    if (effects.complete) {
      onComplete?.()
    }
    return getStatus(runtimeHomePath)
  }
  return finishCodexHookPass(runtimeHomePath, effects, getStatus, onComplete)
}

export async function removeCodexHooksExclusively(
  codexHashes: readonly CodexHookHashes[],
  getStatus: () => AgentHookInstallStatus
): Promise<AgentHookInstallStatus> {
  const runtimeHomePath = getOrcaManagedCodexHomePath()
  const configPath = getConfigPath(runtimeHomePath)
  if (existsSync(configPath)) {
    // Rebuild first to move user approvals back from slots shifted by Orca's group.
    await refreshCodexRuntimeUserHooksExclusively(runtimeHomePath, getStatus)
  }
  // Rebuild leaves runtime hooks untouched when system hooks are unreadable, so strip them here too.
  const stripped = stripCodexManagedHookEffects(runtimeHomePath, codexHashes)
  // A malformed runtime file must not strand real-home or legacy hooks after disabling.
  const cleanup = await removeRealHomeCodexHookForOptOut(codexHashes)
  await cleanupLegacyManagedHookRepresentations()
  if (cleanup !== 'removed') {
    return removalFailure(getRealHomeHooksJsonPath(), cleanup)
  }
  return stripped.kind === 'status' ? stripped.status : getStatus()
}

async function removalFailure(
  path: string,
  failure: AgentHookInstallStatus | 'unavailable'
): Promise<AgentHookInstallStatus> {
  const raw = await readFile(path, 'utf8').catch((error: unknown) => errorStatus('codex', error))
  if (typeof raw !== 'string') {
    return failure === 'unavailable' ? { ...raw, configPath: path, failureKind: 'read' } : failure
  }
  const { config, unparsable } = parseHooksJson(raw)
  if (failure === 'unavailable') {
    return hooksJsonErrorStatus('codex', path, 'Could not read Codex hooks.json', unparsable)
  }
  const matches = createManagedCommandMatcher(getCodexManagedScriptFileName())
  const managedHooksPresent = stripManagedHookEntries({ ...config?.hooks }, matches)
  return { ...failure, managedHooksPresent }
}

export async function removeCodexAccountHooks(
  accounts: CodexHookAccountHomes,
  removeShared: () => Promise<AgentHookInstallStatus>
): Promise<AgentHookInstallStatus> {
  const matches = createManagedCommandMatcher(getCodexManagedScriptFileName())
  let failure: AgentHookInstallStatus | undefined
  const inPlace = new Set(accounts.inPlace)
  const inPlaceHashes = inPlace.size ? await readEveryKnownCodexHookHashesAsync() : undefined
  for (const runtimeHomePath of new Set([...inPlace, ...(accounts.mirrored ?? [])])) {
    const configPath = getConfigPath(runtimeHomePath)
    if (inPlaceHashes && inPlace.has(runtimeHomePath)) {
      // SSH accounts have their own user hooks. Never rebuild them from the host's ~/.codex.
      const result = await removeRealHomeCodexHookForOptOut(
        inPlaceHashes,
        getInPlaceCodexHookHome(runtimeHomePath)
      )
      if (result !== 'removed') {
        failure ??= await removalFailure(configPath, result)
      }
      continue
    }
    const result = await runExclusivelyForRuntimeAndSystemTrustConfig(runtimeHomePath, async () => {
      const raw = await readFile(configPath, 'utf8').catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
      if (raw === null) {
        return
      }
      const { config, unparsable } = parseHooksJson(raw)
      if (!config) {
        return hooksJsonErrorStatus(
          'codex',
          configPath,
          'Could not parse Codex hooks.json',
          unparsable
        )
      }
      if (
        !Object.values(config.hooks ?? {}).some(
          (group) =>
            Array.isArray(group) &&
            group.some((entry) => hookDefinitionHasManagedCommand(entry, matches))
        )
      ) {
        return
      }
      const effects = await runCodexHookPassEffectsOffMain({
        mode: 'strip',
        runtimeHomePath,
        codexHashes: await readEveryKnownCodexHookHashesAsync()
      })
      return effects.kind === 'status' ? effects.status : undefined
    }).catch((error: unknown) => removalFailure(configPath, errorStatus('codex', error)))
    if (result?.state === 'error') {
      failure ??= result
    }
  }
  const shared = await removeShared()
  return failure ?? shared
}
