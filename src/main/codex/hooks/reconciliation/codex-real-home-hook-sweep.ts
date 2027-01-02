import {
  createManagedCommandMatcher,
  stripManagedHookEntries
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-write'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJsonWithRaw } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { resolveHooksJsonWritePath } from '../../../agent-hooks/installation/configuration/hook-config-write-path'
import { assertHooksJsonGeneration } from './codex-real-home-hooks-json'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import {
  getRealHomeCodexHookHome,
  type CodexHookHome
} from '../../trust/hooks/codex-hook-orca-approvals'
import { mutateRealHomeHooksPreservingUserTrust } from '../../trust/hooks/codex-user-hook-trust-moves'

/** Move shifted user approvals; the caller removes Orca's own approvals. */
export function sweepRealHomeCodexHook(
  home: CodexHookHome = getRealHomeCodexHookHome()
): 'removed' | 'unavailable' {
  const { hooksJsonPath } = home
  // Guard the exact bytes parsed against concurrent saves.
  const { raw: previousRaw, config } = readHooksJsonWithRaw(hooksJsonPath)
  if (!config) {
    // Keep the managed lane until a readable file proves cleanup succeeded.
    return 'unavailable'
  }
  if (!config.hooks || previousRaw === null) {
    return 'removed'
  }
  const isManagedCommand = createManagedCommandMatcher(getCodexManagedScriptFileName())
  const nextHooks: Record<string, HookDefinition[]> = { ...config.hooks }
  if (stripManagedHookEntries(nextHooks, isManagedCommand)) {
    const hooksWritePath = resolveHooksJsonWritePath(hooksJsonPath)
    mutateRealHomeHooksPreservingUserTrust({
      sourcePaths: home.keySourcePaths,
      tomlPath: home.tomlPath,
      beforeHooks: config.hooks,
      afterHooks: nextHooks,
      writeHooks: () => {
        assertHooksJsonGeneration(hooksJsonPath, hooksWritePath, previousRaw)
        writeHooksJson(hooksWritePath, { ...config, hooks: nextHooks }, { preserveMode: true })
      }
    })
  }
  return 'removed'
}
