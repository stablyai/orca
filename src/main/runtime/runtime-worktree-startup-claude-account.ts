import type { ClaudeRateLimitAccountsState } from '../../shared/agent-accounts/managed-account-types'
import { resolveClaudeLaunchAccount } from '../claude-accounts/claude-launch-account'
import type { RuntimeManagedWorktreeCreateArgs } from './workspaces/creation/runtime-managed-worktree-create-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { LocalWindowsTerminalRuntimeOptions } from '../../shared/shell/launch/local-windows-terminal-runtime'
import type { ClaudeAccountSelectionTarget } from '../claude-accounts/selection/runtime-selection'
import type { PrepareClaudeAuth } from '../pty/host-env/types'
import { preparePinnableClaudeAuth } from '../ipc/pty/claude-pinned-spawn'
import { getCodexSelectionTargetForPty } from '../ipc/pty/host-env/codex-home'
import { newWorktreeLaunchScope } from './terminal/launch/agent-launch-scope-runtime'
import { resolveLocalProjectRuntimeForRepo } from '../workspaces/execution-host/local-project-runtime-resolution'
import { resolveLocalPtyOptions } from '../workspaces/execution-host/local-project-runtime-pty-options'

/**
 * Resolves and validates a create's `--account` before anything is created on disk; the caller
 * then prepares the account's folder, also before the checkout.
 *
 * Refusals must come first because the startup terminal is spawned after the checkout exists,
 * and a failure there is only a warning on an otherwise successful create — a worktree whose
 * agent silently never started, or worse, started on the host's active account.
 */
export function resolveWorktreeStartupClaudeAccount(args: {
  request: Pick<
    RuntimeManagedWorktreeCreateArgs,
    'startupClaudeAccount' | 'startupAgent' | 'startup'
  >
  createRouteKind: 'local' | 'ssh' | 'runtime'
  canSpawn: boolean
  listClaudeAccounts: () => ClaudeRateLimitAccountsState
}): string | undefined {
  const selector = args.request.startupClaudeAccount
  if (selector === undefined) {
    return undefined
  }
  if (args.request.startupAgent !== 'claude' || args.request.startup) {
    throw new Error('--account requires --agent claude.')
  }
  if (args.createRouteKind !== 'local') {
    throw new Error(
      'Claude --account launches run on this Orca host only; they are not supported for SSH or connected-server workspaces.'
    )
  }
  if (!args.canSpawn) {
    throw new Error('This Orca runtime cannot start Claude --account terminals.')
  }
  return resolveClaudeLaunchAccount(args.listClaudeAccounts(), selector).accountId
}

/** The account target the startup spawn will resolve, known before its worktree exists. */
export function worktreeStartupClaudeAccountTarget(args: {
  store: Parameters<typeof resolveLocalProjectRuntimeForRepo>[0]
  settings: Parameters<typeof resolveLocalPtyOptions>[0] &
    Parameters<typeof newWorktreeLaunchScope>[1]
  repo: Repo
  /** The startup agent's planned PTY, which the spawn uses as is. */
  plannedPty: LocalWindowsTerminalRuntimeOptions | undefined
}): ClaudeAccountSelectionTarget {
  const options =
    args.plannedPty ??
    resolveLocalPtyOptions(
      args.settings,
      resolveLocalProjectRuntimeForRepo(args.store, args.repo),
      undefined
    )
  return getCodexSelectionTargetForPty(
    options.shellOverride,
    newWorktreeLaunchScope(args.repo, args.settings).path,
    options.terminalWindowsWslDistro ?? null
  )
}

/** Resolves a create's `--account` and prepares its folder, both before the checkout exists. */
export async function prepareWorktreeStartupClaudeAccount(
  args: Parameters<typeof resolveWorktreeStartupClaudeAccount>[0] & {
    target: Parameters<typeof worktreeStartupClaudeAccountTarget>[0]
    prepareClaudeAuth: PrepareClaudeAuth | null
  }
): Promise<string | undefined> {
  const accountId = resolveWorktreeStartupClaudeAccount(args)
  // Without a runtime preparer (headless serve) the PTY layer's own one decides at spawn.
  if (accountId && args.prepareClaudeAuth) {
    await preparePinnableClaudeAuth(
      args.prepareClaudeAuth,
      worktreeStartupClaudeAccountTarget(args.target),
      accountId
    )
  }
  return accountId
}
