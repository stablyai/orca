import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'

type PreparedClaudeEnv = {
  router: ClaudeProfileRouter
  key: string
  env: Readonly<Record<string, string>>
}

type PendingClaudeEnv = {
  router: ClaudeProfileRouter
  key: string
  promise: Promise<Readonly<Record<string, string>> | null>
}

type ClaudeChatEnvDeps = {
  getSettings: () => Partial<
    Pick<
      GlobalSettings,
      | 'claudeManagedAccounts'
      | 'activeClaudeManagedAccountId'
      | 'activeClaudeManagedAccountIdsByRuntime'
    >
  >
  accounts: {
    prepareHostAgentLaunch(agent: string | null | undefined): Promise<void>
    hostLaunchEnvFor(agent: string | null | undefined): Readonly<Record<string, string>>
  }
}

function claudeChatEnvPatch(input: {
  configDir: string
  pointer: string | undefined
  injected: string | undefined
  userConfigDir: string | undefined
}): Record<string, string> {
  const patch: Record<string, string> = { CLAUDE_CONFIG_DIR: input.configDir }
  if (input.pointer) {
    patch[CLAUDE_PROFILE_POINTER_ENV] = input.pointer
  }
  patch[CLAUDE_INJECTED_CONFIG_DIR_ENV] = input.injected || input.configDir
  if (input.userConfigDir) {
    patch[CLAUDE_USER_CONFIG_DIR_ENV] = input.userConfigDir
  }
  return patch
}

/** Single-flight and memoized host Claude account env preparation for non-Claude chat spawns. */
export function createStructuredSessionClaudeChatEnvPreparer(
  getDeps: () => ClaudeChatEnvDeps
): () => Promise<Readonly<Record<string, string>> | null> {
  let prepared: PreparedClaudeEnv | null = null
  let pending: PendingClaudeEnv | null = null

  return async () => {
    const { getSettings, accounts } = getDeps()
    const router = getClaudeProfileRouter()
    if (!router) {
      prepared = null
      // A WSL guest host has no local account services; its desktop pushes the distro's account env.
      await accounts.prepareHostAgentLaunch('claude')
      const pushed = accounts.hostLaunchEnvFor('claude')
      const configDir = pushed.CLAUDE_CONFIG_DIR?.trim()
      if (!configDir) {
        return null
      }
      return claudeChatEnvPatch({
        configDir,
        pointer: pushed[CLAUDE_PROFILE_POINTER_ENV]?.trim(),
        injected: pushed[CLAUDE_INJECTED_CONFIG_DIR_ENV]?.trim(),
        userConfigDir: pushed[CLAUDE_USER_CONFIG_DIR_ENV]?.trim()
      })
    }
    const readSelectionKey = (): string | null => {
      const settings = getSettings()
      const hostAccountId = normalizeClaudeRuntimeSelection(settings).host
      if (hostAccountId === null) {
        return null
      }
      const account = settings.claudeManagedAccounts?.find(
        (candidate) => candidate.id === hostAccountId
      )
      if (account?.managedAuthRuntime === 'wsl') {
        return null
      }
      const accountKey = account
        ? `${account.managedAuthPath ?? ''}\0${account.lastAuthenticatedAt ?? 0}`
        : ''
      return `${router.pointerPath}\0${hostAccountId}\0${accountKey}`
    }
    const routedHomeMatches = (
      env: Readonly<Record<string, string>> | null,
      trustWhenUnverifiable: boolean
    ): boolean => {
      if (typeof router.routedHome !== 'function') {
        return trustWhenUnverifiable
      }
      let expected: string | null
      try {
        expected = router.routedHome()
      } catch {
        return trustWhenUnverifiable
      }
      if (expected === null) {
        return env === null
      }
      if (env === null) {
        return false
      }
      const actual = env.CLAUDE_CONFIG_DIR?.trim()
      return (
        Boolean(actual) &&
        normalizeRuntimePathForComparison(actual!) === normalizeRuntimePathForComparison(expected)
      )
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const key = readSelectionKey()
      if (key === null) {
        prepared = null
        return null
      }
      const cached = prepared
      if (cached?.router === router && cached.key === key && routedHomeMatches(cached.env, false)) {
        return cached.env
      }
      if (cached) {
        prepared = null
      }
      if (pending?.router === router && pending.key === key) {
        const result = await pending.promise
        if (readSelectionKey() === key && routedHomeMatches(result, true)) {
          return result
        }
        continue
      }
      const work = (async (): Promise<Readonly<Record<string, string>> | null> => {
        const preparation = await router.prepareLaunch()
        const configDir = preparation.envPatch.CLAUDE_CONFIG_DIR?.trim()
        if (!configDir) {
          return null
        }
        return claudeChatEnvPatch({
          configDir,
          pointer: preparation.envPatch[CLAUDE_PROFILE_POINTER_ENV]?.trim(),
          injected: preparation.envPatch[CLAUDE_INJECTED_CONFIG_DIR_ENV]?.trim(),
          userConfigDir: preparation.envPatch[CLAUDE_USER_CONFIG_DIR_ENV]?.trim()
        })
      })()
      const entry = { router, key, promise: work }
      pending = entry
      try {
        const preparedEnv = await work
        if (readSelectionKey() === key && routedHomeMatches(preparedEnv, true)) {
          if (preparedEnv) {
            prepared = { router, key, env: preparedEnv }
          }
          return preparedEnv
        }
      } finally {
        if (pending === entry) {
          pending = null
        }
      }
    }
    return null
  }
}
