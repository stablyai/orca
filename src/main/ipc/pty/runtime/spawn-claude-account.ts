import { withClaudeProfileTerminalEnv } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isClaudeLaunchCommand } from '../../../pty/host-env/fresh-spawn-routing'
import {
  isFreshClaudeLaunch,
  preparePinnableClaudeAuth,
  markClaudePtySpawnedForAuth
} from '../claude-pinned-spawn'
import { resolveProjectClaudeAccount } from '../../../claude-accounts/project-claude-account-resolution'
import { isPinnableClaudeAccountId } from '../../../../shared/claude/project-claude-account-preference'
import type { RuntimePtySpawnState } from './spawn-state'

/**
 * The `--account` a fresh runtime spawn must run on, refused where a pinned launch cannot run.
 * With no explicit `--account`, falls back to the launch config's recorded choice, then the
 * project's saved default; that fallback never throws, since it never applies to SSH, WSL or
 * non-Claude launches. Call after `ctx.codexSelectionTarget` is set.
 */
export function resolveRuntimeSpawnClaudeAccount(ctx: RuntimePtySpawnState): string | undefined {
  if (ctx.preAdoptedStablePane) {
    return undefined
  }
  const explicit = ctx.args.claudeAccountId
  // Why: the active sentinel is a soft choice, never an account to pin.
  if (explicit && isPinnableClaudeAccountId(explicit)) {
    if (ctx.args.connectionId) {
      throw new Error('Claude --account launches are not supported for SSH workspaces.')
    }
    if (!isClaudeLaunchCommand(ctx.args.command) && ctx.args.launchAgent !== 'claude') {
      throw new Error('--account applies only to Claude launches.')
    }
    return explicit
  }
  if (
    ctx.args.connectionId ||
    !isFreshClaudeLaunch({ ...ctx.args, preAdoptedStablePane: false }, undefined, {
      trustLaunchAgent: true
    })
  ) {
    return undefined
  }
  return resolveProjectClaudeAccount({
    getRepo: (repoId) => ctx.deps.store?.getRepo?.(repoId),
    // Why: an in-place section launch is placed in a folder; its project is the section's.
    worktreeId: ctx.args.trustWorktreeId ?? ctx.args.worktreeId,
    launchConfigAccountId: ctx.args.launchConfigClaudeAccountId,
    target: ctx.codexSelectionTarget
  })
}

export function isRuntimeClaudeLaunch(
  ctx: RuntimePtySpawnState,
  pinnedAccountId: string | undefined
): boolean {
  return isFreshClaudeLaunch(
    { ...ctx.args, preAdoptedStablePane: Boolean(ctx.preAdoptedStablePane) },
    pinnedAccountId
  )
}

export async function prepareRuntimeSpawnClaudeAuth(
  ctx: RuntimePtySpawnState,
  pinnedAccountId: string | undefined
): Promise<RuntimePtySpawnState['claudeAuth']> {
  if (!ctx.isClaudeLaunch) {
    if (pinnedAccountId) {
      throw new Error('This Orca runtime cannot prepare Claude accounts for --account launches.')
    }
    return null
  }
  return preparePinnableClaudeAuth(
    ctx.deps.prepareClaudeAuth,
    ctx.codexSelectionTarget,
    pinnedAccountId
  )
}

export function markRuntimeClaudePtySpawned(
  pty: { id: string; isReattach?: boolean },
  ctx: RuntimePtySpawnState
): void {
  markClaudePtySpawnedForAuth(pty, ctx.claudeAuth, ctx.args.launchConfigClaudeAccountId)
}

/** Skips pinned panes: the routed pointer would send their `claude` back to the selected account. */
export function applyRuntimeClaudeProfileTerminalEnv(ctx: RuntimePtySpawnState): void {
  if (!ctx.claudeAuth?.pinnedAccountId) {
    ctx.args.env = withClaudeProfileTerminalEnv(ctx.args.env, ctx.codexSelectionTarget)
  }
}
