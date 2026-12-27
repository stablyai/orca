import type { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TerminalCreateOptions } from './terminal-create-options'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import { prepareClaudeTerminalAccount } from '../../../claude-accounts/profiles/routing/claude-terminal-account'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import {
  CLAUDE_PINNED_CONFIG_DIR_ENV,
  CLAUDE_SESSION_ACCOUNT_ID_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'

export async function prepareHostAgentTerminalLaunch(
  workspace: TerminalWorkspaceLaunchScope,
  opts: TerminalCreateOptions,
  resolvedLaunch: TerminalCreateOptions,
  accounts: Pick<RuntimeAccountController, 'prepareHostAgentLaunch' | 'hostLaunchEnvFor'>
): Promise<TerminalCreateOptions> {
  if (
    resolvedLaunch.env?.[CLAUDE_PINNED_CONFIG_DIR_ENV] &&
    (workspace.connectionId ||
      resolvedLaunch.launchRuntime?.pty.terminalWindowsWslDistro ||
      parseWslUncPath(
        resolveTerminalStartupCwd(workspace.path, resolvedLaunch.cwd ?? opts.cwd) ?? workspace.path
      ))
  ) {
    throw new Error('The selected Claude account is not available on this execution host.')
  }
  const pinnedId = resolvedLaunch.env?.[CLAUDE_SESSION_ACCOUNT_ID_ENV]
  if (pinnedId) {
    const accountEnv = await prepareClaudeTerminalAccount(pinnedId, resolvedLaunch.env)
    if (accountEnv.CLAUDE_CONFIG_DIR !== resolvedLaunch.env?.[CLAUDE_PINNED_CONFIG_DIR_ENV]) {
      throw new Error(
        'The selected Claude account has changed. Start a new session on that account.'
      )
    }
    return applyRemoteViewerLaunchEnv(
      { ...resolvedLaunch, env: { ...resolvedLaunch.env, ...accountEnv } },
      opts.terminalImageViewerSupported
    )
  }
  // An SSH workspace's shell runs on that machine, where this distro's account paths mean nothing.
  if (workspace.connectionId) {
    return applyRemoteViewerLaunchEnv(resolvedLaunch, opts.terminalImageViewerSupported)
  }
  if (resolvedLaunch.launchAgent) {
    await accounts.prepareHostAgentLaunch(resolvedLaunch.launchAgent)
  }
  const hostLaunchEnv = accounts.hostLaunchEnvFor(resolvedLaunch.launchAgent)
  const launch = withHostAccountLaunchEnv(opts, resolvedLaunch, hostLaunchEnv)
  return applyRemoteViewerLaunchEnv(launch, opts.terminalImageViewerSupported)
}

/** Desktop-selected account env overrides the launch plan; explicit caller env/accountEnv still wins. */
export function withHostAccountLaunchEnv(
  requested: Pick<TerminalCreateOptions, 'env' | 'accountEnv'>,
  launch: TerminalCreateOptions,
  accountEnv: Readonly<Record<string, string>>
): TerminalCreateOptions {
  if (Object.keys(accountEnv).length === 0) {
    return launch
  }
  return {
    ...launch,
    env: {
      ...launch.env,
      ...accountEnv,
      ...requested.env,
      ...requested.accountEnv
    }
  }
}
