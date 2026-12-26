import { existsSync } from 'node:fs'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { removeRuntimeManagedHookTrustEntries } from '../../trust/hooks/codex-hook-trust-cleanup'
import { getConfigPath, writeCodexHooksJson } from '../definitions/codex-hook-definition'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import type { CodexHookPassEffects } from './codex-hook-install-effects'

/**
 * Removes Orca's managed hooks and their trust from one home and keeps the user's own hooks.
 * Needs no system source, so it still works when ~/.codex/hooks.json is unreadable.
 */
export function stripCodexManagedHookEffects(
  runtimeHomePath: string,
  codexHashes: readonly CodexHookHashes[]
): CodexHookPassEffects {
  const configPath = getConfigPath(runtimeHomePath)
  const configExists = existsSync(configPath)
  const { config, unparsable } = readHooksJsonWithRaw(configPath)
  if (!config) {
    return {
      kind: 'status',
      // A malformed runtime file must not skip legacy cleanup after disabling.
      cleanupFirst: true,
      status: hooksJsonErrorStatus(
        'codex',
        configPath,
        'Could not parse Codex hooks.json',
        unparsable
      )
    }
  }
  const nextHooks = { ...config.hooks }
  // Match by filename to remove older builds' hooks even after script relocation.
  const isManagedCommand = createManagedCommandMatcher(getCodexManagedScriptFileName())
  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }
  if (configExists) {
    // Strip top-level plugin metadata that makes Codex reject hooks.json.
    writeCodexHooksJson(configPath, nextHooks, { managedHome: true })
  }
  removeRuntimeManagedHookTrustEntries(configPath, codexHashes, runtimeHomePath)
  return { kind: 'written', complete: true }
}
