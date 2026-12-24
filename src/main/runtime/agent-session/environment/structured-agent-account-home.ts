import type { TargetAccount } from '../launch/structured-agent-account-route'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeRoutedHomeAsync } from '../../../claude-accounts/profiles/routing/claude-profile-routed-home'
import { claudePinnedAccountId } from '../../../claude-accounts/profiles/routing/claude-profile-project-pin'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import {
  resolveOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../../codex/configuration/homes/codex-home-paths'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Share account-home resolution between create pins and recordless catalog fingerprints or pickers show another account's models.

export type StructuredClaudeAccountHomeDeps = {
  launchEnv: NodeJS.ProcessEnv
  wslDistro: string | null
  /** `identity` names the selected account before its folder exists; the default checks availability. */
  purpose?: 'identity'
  /** The chat's workspace; it or its project may pin an account over the selection. */
  worktreeId?: string
  /** The pin a launch already read, so its probe and its spawn cannot follow different edits. */
  pin?: string | null
  getClaudeConfigDirectory: (
    target: { runtime: 'host' } | { runtime: 'wsl'; wslDistro: string }
  ) => string | null | undefined
}

export async function resolveStructuredClaudeAccountHomePath(
  deps: StructuredClaudeAccountHomeDeps
): Promise<string> {
  // Why only an account: System default keeps the launch-env and configured homes below.
  const router = deps.wslDistro ? undefined : getClaudeProfileRouter()
  const pinned = !router
    ? null
    : deps.pin !== undefined
      ? deps.pin
      : claudePinnedAccountId(router, { worktreeId: deps.worktreeId })
  const accountHome = router
    ? await claudeRoutedHomeAsync(
        router,
        deps.purpose === 'identity' ? 'identity' : 'checked',
        pinned
      )
    : null
  if (accountHome) {
    return accountHome
  }
  if (pinned) {
    // System default holds the pinned login, so a configured launch directory must not override it.
    return deps.getClaudeConfigDirectory({ runtime: 'host' })?.trim() || join(homedir(), '.claude')
  }
  return (
    deps.launchEnv.CLAUDE_CONFIG_DIR?.trim() ||
    deps
      .getClaudeConfigDirectory(
        deps.wslDistro ? { runtime: 'wsl', wslDistro: deps.wslDistro } : { runtime: 'host' }
      )
      ?.trim() ||
    join(homedir(), '.claude')
  )
}

/** A Codex chat home lookup; the workspace lets it or its project pin an account. */
export type StructuredCodexLaunchHomeInput = {
  targetAccount?: TargetAccount
  onVerified?: (check: (path: string | null) => Promise<void>) => void
  assertHome?: (home: string | null) => void | Promise<void>
  reusePreparedLaunch?: boolean
  launchEnv: NodeJS.ProcessEnv
  worktreeId?: string
  pollWindowsSandboxMarker?: boolean
}

export type StructuredCodexAccountHomeDeps = {
  launchEnv: NodeJS.ProcessEnv
  worktreeId?: string
  /** Resolve create-prepared or side-effect-free read homes identically; null selects env/system defaults. Reads must not sync homes or clear selections. */
  resolveLaunchHome:
    | ((input: StructuredCodexLaunchHomeInput) => string | null | Promise<string | null>)
    | null
}

export async function resolveStructuredCodexAccountHomePath(
  deps: StructuredCodexAccountHomeDeps
): Promise<string> {
  // A create has no process yet, so the current selection is what it must follow.
  const resolvedHome = await deps.resolveLaunchHome?.({
    launchEnv: deps.launchEnv,
    ...(deps.worktreeId ? { worktreeId: deps.worktreeId } : {})
  })
  const configuredHome = deps.launchEnv.CODEX_HOME
  return (
    resolvedHome?.trim() ||
    (deps.resolveLaunchHome ? getSystemCodexHomePath() : configuredHome?.trim()) ||
    getSystemCodexHomePath()
  )
}

export function resolveStructuredCodexAccountKind(
  home: string,
  settings: Partial<
    Pick<
      GlobalSettings,
      | 'codexManagedAccounts'
      | 'activeCodexManagedAccountId'
      | 'activeCodexManagedAccountIdsByRuntime'
    >
  >
): AgentSessionAccountKind | undefined {
  const same = (other: string): boolean =>
    normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(other)
  if (
    (settings.codexManagedAccounts ?? []).some(
      (account) =>
        account.managedHomeRuntime !== 'wsl' &&
        !parseWslUncPath(account.managedHomePath) &&
        same(account.managedHomePath)
    )
  ) {
    return 'managed'
  }
  if (same(getSystemCodexHomePath())) {
    return 'system'
  }
  if (same(resolveOrcaManagedCodexHomePath())) {
    return normalizeCodexRuntimeSelection(settings).host ? 'managed' : 'system'
  }
  return undefined
}

/** Account home from the launch overlay over the runtime env, then the user-home default. */
export function resolveStructuredEnvAccountHomePath(input: {
  launchEnv: NodeJS.ProcessEnv
  variable: string
  /** `env` has the runtime env as its prototype: spreading it or Object.keys drops host values. */
  defaultPath: (homePath: string, env: NodeJS.ProcessEnv) => string
  homePath?: string
}): string {
  const env: NodeJS.ProcessEnv = Object.assign(Object.create(process.env), input.launchEnv)
  return resolveAbsoluteDirOverride(
    env[input.variable],
    input.defaultPath(input.homePath ?? homedir(), env)
  )
}
