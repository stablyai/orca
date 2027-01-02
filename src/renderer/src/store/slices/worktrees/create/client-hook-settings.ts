import type {
  RepoHookSettings,
  ShippedRepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { areDevcontainerSetupSteps } from '#shared/workspace-setup/devcontainer-setup-commands'
import { mergeShippedHookSettings } from '#shared/workspace-setup/hooks/merge-shipped-hook-settings'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { getIntlLocale, translate } from '@/i18n/i18n'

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
  const commands = hookSettings.scripts?.devcontainerCommands
  if (areDevcontainerSetupSteps(commands, scripts.setup)) {
    scripts.devcontainerCommands = commands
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

/** The desktop-owned row whose Settings scripts travel with a runtime create. */
export function findClientHookRepo(repos: readonly Repo[], repo: Repo): Repo | undefined {
  return (
    repos.find((row) => repoMatchesHostIdentity(row, repo.id, LOCAL_EXECUTION_HOST_ID)) ??
    repos.find((row) => repoMatchesHostIdentity(row, repo.id, getRepoExecutionHostId(repo)))
  )
}

/** The repo as the runtime host will see it for this create, so the setup prompt matches admission. */
export function withClientSetupSettings<T extends Repo>(
  repo: T | undefined,
  repos: readonly Repo[]
): T | undefined {
  if (!repo || getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
    return repo
  }
  return mergeShippedHookSettings(
    repo,
    pickClientHookSettings(findClientHookRepo(repos, repo)?.hookSettings).hookSettings
  )
}
