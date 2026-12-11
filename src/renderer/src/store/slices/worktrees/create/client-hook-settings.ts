import type {
  RepoHookSettings,
  ShippedRepoHookSettings
} from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { getIntlLocale, translate } from '../../../../i18n/i18n'

/**
 * Matches the `worktree.create` schema cap. Settings can hold longer scripts, but
 * sending one would reject the whole create, so oversized scripts are left behind
 * (never truncated) and reported through `warnings`.
 */
export const MAX_SHIPPED_HOOK_SCRIPT_LENGTH = 100_000

export type PickedClientHookSettings = {
  hookSettings?: ShippedRepoHookSettings
  warnings: string[]
}

/** Only scripts and policies travel to a runtime host; paths and repo ids stay on this machine. */
export function pickClientHookSettings(
  hookSettings: RepoHookSettings | undefined
): PickedClientHookSettings {
  if (!hookSettings) {
    return { warnings: [] }
  }
  const warnings: string[] = []
  const scripts: NonNullable<ShippedRepoHookSettings['scripts']> = {}
  for (const kind of ['setup', 'archive'] as const) {
    const script = hookSettings.scripts?.[kind]
    if (!script?.trim()) {
      continue
    }
    if (script.length > MAX_SHIPPED_HOOK_SCRIPT_LENGTH) {
      const limit = MAX_SHIPPED_HOOK_SCRIPT_LENGTH.toLocaleString(getIntlLocale())
      warnings.push(
        kind === 'setup'
          ? translate(
              'components.toastFallbacks.setupScriptNotSentTooLarge',
              'The setup script was not sent to the workspace host because it exceeds {{limit}} characters.',
              { limit }
            )
          : translate(
              'components.toastFallbacks.archiveScriptNotSentTooLarge',
              'The archive script was not sent to the workspace host because it exceeds {{limit}} characters.',
              { limit }
            )
      )
      continue
    }
    scripts[kind] = script
  }
  const picked: ShippedRepoHookSettings = {
    ...(Object.keys(scripts).length > 0 ? { scripts } : {}),
    ...(hookSettings.setupRunPolicy ? { setupRunPolicy: hookSettings.setupRunPolicy } : {}),
    ...(hookSettings.commandSourcePolicy
      ? { commandSourcePolicy: hookSettings.commandSourcePolicy }
      : {})
  }
  return {
    hookSettings:
      picked.scripts || picked.setupRunPolicy || picked.commandSourcePolicy ? picked : undefined,
    warnings
  }
}
