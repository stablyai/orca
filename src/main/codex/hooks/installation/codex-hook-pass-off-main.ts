import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  adoptFileObservation,
  captureFileObservation
} from '../../../filesystem/file-content-observation'
import {
  runCodexHookFileTaskOffMain,
  runCodexHookPassOnTrustWorker
} from '../../trust/project-trust/codex-project-trust-worker-client'
import { cleanupLegacyManagedHookRepresentations } from '../reconciliation/codex-hook-reconciliation-files'
import { getCodexConfigTomlPath, getConfigPath } from '../definitions/codex-hook-definition'
import type { CodexHookPassEffects } from './codex-hook-install-effects'
import type { CodexLaunchConfigPreparation } from './codex-hook-launch-preparation'
import type { CodexHookPassRequest } from './codex-hook-pass-worker'
import type { CodexSettingsPromotionHomes } from '../../configuration/settings/config-settings-promotion'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'

export function mirrorCodexLaunchConfigOffMain(
  homes: CodexSettingsPromotionHomes = {
    runtimeHomePath: resolveOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
): Promise<boolean> {
  return runExclusivelyForRuntimeAndSystemTrustConfig(
    homes.runtimeHomePath,
    async () => {
      const result = await runCodexHookPassOnTrustWorker({
        mode: 'mirror',
        runtimeHomePath: homes.runtimeHomePath,
        configMirror: homes,
        observation: null
      })
      if (result.config && 'error' in result.config) {
        throw result.config.error
      }
      return result.config?.value ?? false
    },
    getCodexConfigTomlPath(homes.systemHomePath)
  )
}

/**
 * Runs a hook pass's file effects on the Codex project trust worker. The caller holds the
 * runtime-before-system lanes until this resolves, which is after the worker has exited when it fails.
 */
export async function runCodexHookPassEffectsOffMain(
  request: CodexHookPassRequest,
  configPreparation?: CodexLaunchConfigPreparation
): Promise<CodexHookPassEffects> {
  const configMirror = configPreparation?.pendingMirror() ?? null
  const observation = captureFileObservation()
  let result: Awaited<ReturnType<typeof runCodexHookPassOnTrustWorker>>
  try {
    result = await runCodexHookPassOnTrustWorker({ ...request, configMirror, observation })
  } catch (error) {
    adoptFileObservation({ matches: false, files: [] })
    return recoverAfterWorkerFailure(request, configMirror, error, configPreparation)
  }
  adoptFileObservation(result.observation ?? { matches: false, files: [] })
  if (result.config) {
    configPreparation?.settle(result.config)
  }
  // Settled above, so this only returns the mirror's result or rethrows its error.
  const configComplete = (await configPreparation?.run()) ?? true
  if (result.effectsError) {
    throw result.effectsError
  }
  const effects = result.effects
  if (!effects) {
    return {
      kind: 'status',
      status: hookPassUnavailable(request.runtimeHomePath, 'no result')
    }
  }
  return effects.kind === 'written'
    ? { kind: 'written', complete: effects.complete && configComplete }
    : effects
}

/**
 * The worker died or timed out and has exited. Off cleanup and the owed config mirror are retried
 * once on a fresh worker. The hook install itself is never replayed.
 */
async function recoverAfterWorkerFailure(
  request: CodexHookPassRequest,
  configMirror: CodexSettingsPromotionHomes | null,
  failure: unknown,
  configPreparation?: CodexLaunchConfigPreparation
): Promise<CodexHookPassEffects> {
  const unavailable: CodexHookPassEffects = {
    kind: 'status',
    status: hookPassUnavailable(request.runtimeHomePath, failure)
  }
  if (request.mode !== 'strip' && !configMirror) {
    return unavailable
  }
  const recovery: CodexHookPassRequest =
    request.mode === 'strip'
      ? request
      : { mode: 'mirror', runtimeHomePath: request.runtimeHomePath }
  let recovered: Awaited<ReturnType<typeof runCodexHookPassOnTrustWorker>> | null = null
  try {
    recovered = await runCodexHookPassOnTrustWorker({
      ...recovery,
      configMirror,
      observation: null
    })
  } catch (error) {
    console.warn('[codex-hook-service] hook pass recovery worker failed:', error)
  }
  if (recovered) {
    if (recovered.config) {
      configPreparation?.settle(recovered.config)
    }
    // Settled above, so this only returns the mirror's result or rethrows its error.
    await configPreparation?.run()
    if (request.mode !== 'strip') {
      return unavailable
    }
    if (recovered.effectsError) {
      throw recovered.effectsError
    }
    return recovered.effects ?? unavailable
  }
  if (request.mode === 'strip') {
    // Off still attempts the direct strip when the full user-hook rebuild failed.
    return runCodexHookFileTaskOffMain({
      kind: 'stripManaged',
      homePath: request.runtimeHomePath,
      hashes: request.codexHashes
    }).then((stripped) => (stripped ? { kind: 'written', complete: true } : unavailable))
  }
  await configPreparation?.run()
  return unavailable
}

/** Finish cleanup and status inside the caller's lanes and observation. */
export async function finishCodexHookPass(
  runtimeHomePath: string,
  effects: CodexHookPassEffects,
  getStatus: (runtimeHomePath: string) => Promise<AgentHookInstallStatus>,
  onComplete?: () => void
): Promise<AgentHookInstallStatus> {
  if (effects.kind === 'status') {
    if (effects.cleanupFirst) {
      await cleanupLegacyManagedHookRepresentations()
    }
    return effects.status
  }
  const cleaned = await cleanupLegacyManagedHookRepresentations()
  const status = await getStatus(runtimeHomePath)
  if (effects.complete && cleaned && status.state !== 'error') {
    onComplete?.()
  }
  return status
}

function hookPassUnavailable(runtimeHomePath: string, error: unknown): AgentHookInstallStatus {
  return {
    agent: 'codex',
    state: 'error',
    configPath: getConfigPath(runtimeHomePath),
    managedHooksPresent: false,
    detail: `Codex hooks could not be written: ${error instanceof Error ? error.message : String(error)}`
  }
}
