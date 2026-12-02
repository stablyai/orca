import type { CodexHookHomeChoice } from './codex-hook-reconcile'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  readKnownCodexHookAnswer,
  readRememberedCodexHookHashes
} from '../../trust/hooks/codex-hook-hash-lookup'
import type {
  CodexHookAnswer,
  CodexHookHashes
} from '../../trust/hooks/codex-hook-trust-derivation'
import { runCodexHookFileTaskOffMain } from '../../trust/project-trust/codex-project-trust-worker-client'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import {
  getCodexConfigTomlPath,
  getSystemCodexConfigTomlPath,
  getSystemConfigPath
} from '../definitions/codex-hook-definition'

type ReconcileArgs = {
  hashes: CodexHookHashes | null
  isEnabled: () => boolean
  convertOlderForms: boolean
}

// Allow pruning, settlement and concurrent-save retries without looping indefinitely.
const MAX_PASSES = 4

export async function reconcileCodexHookEntriesInHome(
  homePath: string | null,
  args: ReconcileArgs
): Promise<void> {
  const path = homePath ?? getSystemCodexHomePath()
  try {
    await runExclusivelyForCodexTrustConfig(getCodexConfigTomlPath(path), async () => {
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        if (!args.isEnabled()) {
          return
        }
        const result = await runCodexHookFileTaskOffMain({
          kind: 'reconcile',
          homePath,
          hashes: args.hashes,
          convertOlderForms: args.convertOlderForms,
          rememberedHashes: readRememberedCodexHookHashes()
        })
        if (result === 'settled') {
          return
        }
      }
      throw new Error(`Orca entries in ${path} did not settle`)
    })
  } catch (error) {
    console.warn(`[codex-real-home-hooks] could not reconcile Orca entries in ${path}:`, error)
  }
}

export async function removeRealHomeCodexHookForOptOut(
  hashes: readonly CodexHookHashes[],
  homePath: string | null = null
): Promise<'removed' | 'unavailable'> {
  const path = getCodexConfigTomlPath(homePath ?? getSystemCodexHomePath())
  try {
    return await runExclusivelyForCodexTrustConfig(path, () =>
      runCodexHookFileTaskOffMain({ kind: 'optOut', homePath, hashes })
    )
  } catch (error) {
    console.warn('[codex-real-home-hooks] opt-out cleanup failed:', error)
    return 'unavailable'
  }
}

export async function cleanupLegacyManagedHookRepresentations(): Promise<boolean> {
  try {
    await runExclusivelyForCodexTrustConfig(getSystemCodexConfigTomlPath(), () =>
      runCodexHookFileTaskOffMain({ kind: 'legacyCleanup' })
    )
    return true
  } catch (error) {
    console.warn('[codex-hook-service] failed to clean legacy Codex hooks', error)
    return false
  }
}

export async function readCurrentCodexHookStatus(
  runtimeHomePath: string | undefined,
  resolveHome: () => Promise<CodexHookHomeChoice>
): Promise<AgentHookInstallStatus> {
  if (runtimeHomePath !== undefined) {
    return readCodexHookStatusOffMain(runtimeHomePath, await readKnownCodexHookAnswer())
  }
  const home = await resolveHome()
  if (home.kind === 'unknown') {
    return {
      agent: 'codex',
      state: 'error',
      configPath: getSystemConfigPath(),
      managedHooksPresent: false,
      detail: "The selected Codex account's home is not available yet"
    }
  }
  return readCodexHookStatusOffMain(
    home.kind === 'real' ? null : home.path,
    await readKnownCodexHookAnswer()
  )
}

export function readCodexHookStatusOffMain(
  homePath: string | null,
  answer: CodexHookAnswer | null
): Promise<AgentHookInstallStatus> {
  return runCodexHookFileTaskOffMain({
    kind: 'status',
    homePath,
    answer,
    rememberedHashes: readRememberedCodexHookHashes()
  })
}
