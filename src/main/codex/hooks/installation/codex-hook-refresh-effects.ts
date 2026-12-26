import { mkdirSync } from 'node:fs'
import type { CodexHookPassEffects } from './codex-hook-install-effects'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import { createManagedCommandMatcher } from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import type { CodexSettingsPromotionHomes } from '../../configuration/settings/config-settings-promotion'
import { upsertHookTrustEntries } from '../../trust/toml/config-toml-trust'
import {
  getCodexConfigTomlPath,
  getConfigPath,
  writeCodexHooksJson
} from '../definitions/codex-hook-definition'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import { removeStaleRuntimeHookTrustEntries } from '../../trust/hooks/codex-hook-trust-cleanup'
import { getRuntimeHooksWithSystemUserHooks } from '../../trust/hooks/codex-hook-user-mirroring'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  invalidateCodexRuntimeHookTrustProvenance,
  promoteCodexRuntimeHookApprovalsToSystem,
  snapshotCodexRuntimeHookTrustProvenance
} from '../../trust/hooks/hook-trust-promotion'
import { errorMessage } from '../../../../shared/errors/error-message'

export type CodexRefreshSettingsCopyOptions = {
  skipConfigMirror?: boolean
  configMirror?: CodexSettingsPromotionHomes
  onConfigSettled?: (result: { value: boolean } | { error: unknown }) => void
}

/** A user-hook refresh pass's file effects, up to legacy cleanup; runs on the Codex trust worker. */
export function writeCodexRuntimeUserHookRefreshEffects(
  runtimeHomePath: string,
  options?: CodexRefreshSettingsCopyOptions
): CodexHookPassEffects {
  const configPath = getConfigPath(runtimeHomePath)
  // Save in-Orca approvals before the settings copy or hook rewrite replaces runtime trust.
  let complete = promoteCodexRuntimeHookApprovalsToSystem(runtimeHomePath)
  if (!options?.skipConfigMirror) {
    const mirrorHomes = options?.configMirror ?? {
      runtimeHomePath,
      systemHomePath: getSystemCodexHomePath()
    }
    try {
      mkdirSync(mirrorHomes.runtimeHomePath, { recursive: true })
      const mirrored = syncSystemConfigIntoManagedCodexHome(mirrorHomes)
      options?.onConfigSettled?.({ value: mirrored })
      complete = mirrored && complete
    } catch (error) {
      if (error instanceof ConcurrentFileEditError) {
        throw error
      }
      if (options?.onConfigSettled) {
        options.onConfigSettled({ error })
      } else {
        console.warn('[codex-hook-service] settings copy during hook refresh failed', error)
      }
      complete = false
    }
  }
  const { config, unparsable } = readHooksJsonWithRaw(configPath)
  if (!config) {
    // Malformed runtime hooks must not prevent legacy cleanup during disabled launch prep.
    return {
      kind: 'status',
      cleanupFirst: true,
      status: hooksJsonErrorStatus(
        'codex',
        configPath,
        'Could not parse Codex hooks.json',
        unparsable
      )
    }
  }

  const isManagedCommand = createManagedCommandMatcher(getCodexManagedScriptFileName())
  const hookPlan = getRuntimeHooksWithSystemUserHooks(config.hooks, isManagedCommand, configPath)
  if (!hookPlan) {
    return {
      kind: 'status',
      status: {
        agent: 'codex',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not read system Codex hooks.json'
      }
    }
  }
  config.hooks = hookPlan.hooks
  invalidateCodexRuntimeHookTrustProvenance(runtimeHomePath)
  writeCodexHooksJson(configPath, hookPlan.hooks, { managedHome: true })

  try {
    const tomlPath = getCodexConfigTomlPath(runtimeHomePath)
    // The enabled state goes in the first write so an interrupted pass never leaves a disable enabled.
    const trustEntries = hookPlan.trustEntries.map(({ entry, enabled }) => ({ ...entry, enabled }))
    // Write current user hashes before stale cleanup removes managed trust with status hooks unavailable.
    upsertHookTrustEntries(tomlPath, trustEntries)
    removeStaleRuntimeHookTrustEntries(tomlPath, configPath, trustEntries)
  } catch (error) {
    return {
      kind: 'status',
      status: {
        agent: 'codex',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: `User hooks refreshed but trust entries could not be written: ${errorMessage(error)}. Run /hooks in Codex to approve.`
      }
    }
  }
  const snapshotted = snapshotCodexRuntimeHookTrustProvenance(runtimeHomePath)
  return { kind: 'written', complete: complete && snapshotted }
}
