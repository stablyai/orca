import { toast } from 'sonner'
import { agentSessionSignInCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { workspaceForExternalPort } from '@/lib/workspace-ports/workspace-port-hosts'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { openHostCommandTerminal } from '../../../native-chat/host-access/native-chat-host-command-terminal'
import { nativeChatSignInRunsInWsl } from '../../../native-chat/host-access/native-chat-terminal-sign-in'

/** Runs the login Kiro chats use in a terminal on `target`, against the KIRO_HOME they launch with. */
export async function openKiroSignIn(
  target: RuntimeClientTarget,
  signInEnv: Record<string, string>
): Promise<void> {
  const command = agentSessionSignInCommand('kiro', { remote: target.kind !== 'local' })
  const executionHostId = getRuntimeTargetHostId(target)
  const worktreeId = workspaceForExternalPort(useAppStore.getState(), executionHostId)
  const outcome =
    command && worktreeId
      ? activateAndRevealWorkspaceWithOutcome(worktreeId, {
          executionHostId,
          providesInitialSurface: true
        })
      : null
  if (!command || !worktreeId || !outcome || 'refused' in outcome) {
    if (!outcome || ('refused' in outcome && !outcome.refused.failureNotified)) {
      toast.error(
        translate(
          'accounts.kiro.noWorkspace',
          'Open a workspace on this host to sign in to Kiro CLI.'
        )
      )
    }
    return
  }
  await openHostCommandTerminal(
    runtimeTargetEnvironmentId(target),
    worktreeId,
    undefined,
    command,
    async () =>
      nativeChatSignInRunsInWsl(target, worktreeId) || Object.keys(signInEnv).length === 0
        ? undefined
        : signInEnv
  )
}
