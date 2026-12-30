import type { CodexHookPassEffects } from './codex-hook-install-effects'
import { lstatSync } from 'node:fs'
import {
  createManagedCommandMatcher,
  hookHasManagedCommand
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import { upsertHookTrustEntries } from '../../trust/toml/config-toml-trust'
import {
  getCodexConfigTomlPath,
  getConfigPath,
  getSystemConfigPath,
  writeCodexHooksJson
} from '../definitions/codex-hook-definition'
import {
  CODEX_EVENT_NAME_BY_LABEL,
  getCodexManagedScriptFileName
} from '../definitions/codex-hook-identity'
import { removeStaleRuntimeHookTrustEntries } from '../../trust/hooks/codex-hook-trust-cleanup'
import { getRuntimeHooksWithSystemUserHooks } from '../../trust/hooks/codex-hook-user-mirroring'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  invalidateCodexRuntimeHookTrustProvenance,
  promoteCodexRuntimeHookApprovalsToSystem,
  snapshotCodexRuntimeHookTrustProvenance
} from '../../trust/hooks/hook-trust-promotion'
import { errorMessage } from '#shared/errors/error-message'

/** A user-hook refresh pass's file effects, up to legacy cleanup; runs on the Codex trust worker. */
export function writeCodexRuntimeUserHookRefreshEffects(
  runtimeHomePath: string,
  launchPromotion?: boolean,
  preserveStatus = false
): CodexHookPassEffects {
  const configPath = getConfigPath(runtimeHomePath)
  // Save in-Orca approvals before rewriting the runtime positions they are keyed against.
  let complete = launchPromotion ?? promoteCodexRuntimeHookApprovalsToSystem(runtimeHomePath)
  if (preserveStatus && configPath === getSystemConfigPath()) {
    return { kind: 'written', complete }
  }
  const { raw, config, unparsable } = readHooksJsonWithRaw(configPath)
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
  // A linked runtime file belongs to the system home and cannot establish a prior terminal launch.
  const keepStatus = preserveStatus && raw !== null && !lstatSync(configPath).isSymbolicLink()
  const hookPlan = getRuntimeHooksWithSystemUserHooks(
    config.hooks,
    isManagedCommand,
    configPath,
    keepStatus
  )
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
  if (preserveStatus && raw === null && Object.keys(hookPlan.hooks).length === 0) {
    return { kind: 'written', complete }
  }
  invalidateCodexRuntimeHookTrustProvenance(runtimeHomePath)
  writeCodexHooksJson(configPath, hookPlan.hooks, { managedHome: true })

  try {
    const tomlPath = getCodexConfigTomlPath(runtimeHomePath)
    // The enabled state goes in the first write so an interrupted pass never leaves a disable enabled.
    const trustEntries = hookPlan.trustEntries.map(({ entry, enabled }) => ({ ...entry, enabled }))
    if (launchPromotion === undefined) {
      const mirrored = syncSystemConfigIntoManagedCodexHome({
        runtimeHomePath,
        systemHomePath: getSystemCodexHomePath()
      })
      complete = mirrored && complete
    }
    // Write current user hashes before stale cleanup removes managed trust with status hooks unavailable.
    upsertHookTrustEntries(tomlPath, trustEntries)
    removeStaleRuntimeHookTrustEntries(
      tomlPath,
      configPath,
      trustEntries,
      ({ eventLabel, groupIndex, handlerIndex }) => {
        if (!keepStatus) {
          return false
        }
        const event = CODEX_EVENT_NAME_BY_LABEL[eventLabel]
        const before = config.hooks?.[event]?.[groupIndex]?.hooks?.[handlerIndex]
        const after = hookPlan.hooks[event]?.[groupIndex]?.hooks?.[handlerIndex]
        // Leave an existing decision alone only for the identical handler in the identical slot.
        return !!before && before === after && hookHasManagedCommand(before, isManagedCommand)
      }
    )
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
