import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJsonWithRawAsync } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { resolveTextWritePath } from '../../../filesystem/atomic-text-write-async'
import { writeRealHomeHooksJson } from './codex-real-home-hooks-json'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import type { CodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import { mutateRealHomeHooksPreservingUserTrust } from '../../trust/hooks/codex-user-hook-trust-moves'

/** Move shifted user approvals; the caller removes Orca's own approvals. */
export async function sweepRealHomeCodexHook(
  home: CodexHookHome
): Promise<'removed' | 'unavailable'> {
  const { hooksJsonPath } = home
  // Guard the exact bytes parsed against concurrent saves.
  const { raw: previousRaw, config } = await readHooksJsonWithRawAsync(hooksJsonPath)
  if (!config) {
    // Keep the managed lane until a readable file proves cleanup succeeded.
    return 'unavailable'
  }
  if (!config.hooks || previousRaw === null) {
    return 'removed'
  }
  const isManagedCommand = createManagedCommandMatcher(getCodexManagedScriptFileName())
  const nextHooks: Record<string, HookDefinition[]> = { ...config.hooks }
  let removedAny = false
  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (
      cleaned.length !== definitions.length ||
      cleaned.some((definition, index) => definition !== definitions[index])
    ) {
      removedAny = true
    }
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }
  if (removedAny) {
    const hooksWritePath = await resolveTextWritePath(hooksJsonPath)
    await mutateRealHomeHooksPreservingUserTrust({
      sourcePaths: home.keySourcePaths,
      tomlPath: home.tomlPath,
      beforeHooks: config.hooks,
      afterHooks: nextHooks,
      writeHooks: () =>
        writeRealHomeHooksJson(
          hooksJsonPath,
          { ...config, hooks: nextHooks },
          previousRaw,
          hooksWritePath
        )
    })
  }
  return 'removed'
}
