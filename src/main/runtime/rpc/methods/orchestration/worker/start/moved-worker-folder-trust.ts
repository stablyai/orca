import { TUI_AGENT_CONFIG } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import { claudeLaunchAccountPin } from '../../../../../../../shared/agent-accounts/launch-account-pin'
import { shouldPreTrustAgentWorkspace } from '../../../../../../../shared/agent-launch/permissions/agent-workspace-trust-decision'
import { resolveTerminalWorkspacePath } from '../../../../../../../shared/shell/launch/terminal-startup-cwd'
import { splitWorktreeId } from '../../../../../../../shared/worktree/id'
import { homedir } from 'node:os'
import { grantClaudeWorkspaceTrust } from '../../../../../../claude/configuration/claude-folder-trust-file'
import { isTooBroadToPreTrust } from '../../../../../../../shared/agent-launch/permissions/workspace-pretrust-scope'
import { resolveLocalClaudeTrustConfigAsync } from '../../../../../../claude/configuration/claude-folder-trust-file-async'
import type { GlobalSettings } from '../../../../../../../shared/settings/global-settings-types'
import { agentWorkspaceTrustDecisionForWorkspace } from '../../../../../../agent-launch/trust/agent-workspace-trust-spawn'
import { getClaudeProfileRouter } from '../../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RuntimeStore } from '../../../../../construction/runtime-store-contract'

/** The Claude config folders a resume launched with `accountEnv` may run under; `{}` is the host default. */
function claudeHomesForLaunch(
  accountEnv: Readonly<Record<string, string>> | undefined
): Record<string, string>[] {
  // A pinned login (the coordinator's lent home, or a saved account) runs from that folder alone.
  const pinned = claudeLaunchAccountPin(accountEnv)
  if (pinned) {
    return [{ CLAUDE_CONFIG_DIR: pinned }]
  }
  let routed: string | null = null
  try {
    routed = getClaudeProfileRouter()?.routedHome('identity') ?? null
  } catch {
    routed = null
  }
  return [{}, ...(routed ? [{ CLAUDE_CONFIG_DIR: routed }] : [])]
}

/**
 * A moved worker resumes in a worktree its Claude login has never seen, so Claude would stop at
 * folder trust with nobody watching. Pre-trusts it the way a fresh launch does, in each Claude
 * folder that may run it; best effort, under the same repo and global decision.
 */
export async function trustMovedWorkerFolder(args: {
  agent: TuiAgent
  worktreeId: string
  accountEnv: Readonly<Record<string, string>> | undefined
  store: Pick<RuntimeStore, 'getRepo'> & {
    getSettings: () => Partial<Pick<GlobalSettings, 'agentWorkspaceTrustEnabled'>>
  }
}): Promise<void> {
  if (TUI_AGENT_CONFIG[args.agent].preflightTrust !== 'claude') {
    return
  }
  const repoId = splitWorktreeId(args.worktreeId)?.repoId
  // Another host's agent reads its own config; this host cannot write it here.
  if (!repoId || args.store.getRepo(repoId)?.connectionId) {
    return
  }
  const decision = agentWorkspaceTrustDecisionForWorkspace(args.worktreeId, args.store)
  if (
    !shouldPreTrustAgentWorkspace(args.store.getSettings().agentWorkspaceTrustEnabled, decision)
  ) {
    return
  }
  const root = resolveTerminalWorkspacePath(args.worktreeId, undefined)
  if (!root) {
    return
  }
  // Claude inherits trust from an ancestor: never trust a home or a root.
  if (isTooBroadToPreTrust(root, [homedir(), process.env.HOME, process.env.USERPROFILE])) {
    return
  }
  for (const env of claudeHomesForLaunch(args.accountEnv)) {
    // The same config the fresh-launch writer resolves for this login.
    const target = await resolveLocalClaudeTrustConfigAsync({
      workspacePath: root,
      env: { ...process.env, ...env },
      claudeAuth: null,
      wslDistro: null
    }).catch(() => null)
    await (target ? grantClaudeWorkspaceTrust(target, root) : Promise.resolve()).catch(
      (error: unknown) =>
        console.warn('[orchestration] could not pre-trust a moved worker folder', error)
    )
  }
}
