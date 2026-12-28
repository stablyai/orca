import { toast } from 'sonner'
import { agentSessionSignInCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { SESSION_TABS_CREATE_TERMINAL_SHELL_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getHostShellForProjectRuntime,
  isWslShellName
} from '#shared/shell/launch/local-windows-terminal-runtime'
import { resolveAvailableWindowsTerminalShell } from '#shared/shell/launch/windows-terminal-shell'
import { translate } from '@/i18n/i18n'
import { workspaceForExternalPort } from '@/lib/workspace-ports/workspace-port-hosts'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { worktreeUsesWslPath } from '@/store/terminals/tabs/creation/terminal-workspace-routing'
import { useAppStore } from '@/store/index'
import {
  HostCommandCancelled,
  openHostCommandTerminal,
  type HostCommandTerminalOptions
} from '../../../native-chat/host-access/native-chat-host-command-terminal'
import { nativeChatSignInRunsInWsl } from '../../../native-chat/host-access/native-chat-terminal-sign-in'

function localWindowsHostShell(): string {
  const settingsShell = useAppStore.getState().settings?.terminalWindowsShell
  const host = getHostShellForProjectRuntime(
    settingsShell && !isWslShellName(settingsShell) ? settingsShell : undefined,
    settingsShell ?? undefined
  )
  return resolveAvailableWindowsTerminalShell(host, readLocalGitBashAvailability()) ?? host
}

/** A Windows shell for the store the card read, when the workspace's usual terminal would be WSL. */
async function windowsShellForObservedStore(
  target: RuntimeClientTarget,
  worktreeId: string
): Promise<HostCommandTerminalOptions | undefined> {
  if (!nativeChatSignInRunsInWsl(target, worktreeId)) {
    return undefined
  }
  // A \\wsl$ workspace cannot leave that distro, so its login would not be the Windows store.
  if (worktreeUsesWslPath(useAppStore.getState(), worktreeId)) {
    toast.error(
      translate(
        'accounts.kiro.wslWorkspace',
        'This workspace opens terminals in WSL. Open a Windows workspace on this host to sign in to the Kiro CLI account shown here.'
      )
    )
    throw new HostCommandCancelled()
  }
  if (target.kind === 'local') {
    return { shellOverride: localWindowsHostShell(), forceHostRuntime: true }
  }
  const reported = lastVerifiedRuntimeStatus(
    readRuntimeHostStatusEntry(target.environmentId)
  )?.terminalWindowsShell
  const shell = reported && !isWslShellName(reported) ? reported : 'powershell.exe'
  if (
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      SESSION_TABS_CREATE_TERMINAL_SHELL_RUNTIME_CAPABILITY
    ))
  ) {
    toast.error(
      translate(
        'accounts.kiro.remoteShell',
        'Update Orca on this host so sign-in can open a Windows terminal for the account shown here.'
      )
    )
    throw new HostCommandCancelled()
  }
  return { shell }
}

/** Runs the login Kiro chats use in a terminal on `target`, against the KIRO_HOME they launch with now. */
export async function openKiroSignIn(
  target: RuntimeClientTarget,
  onStatusChanged: () => void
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
  // Filled while the terminal opens, after a stopped host is started. The opener reads it afterward.
  const terminal: HostCommandTerminalOptions = {}
  await openHostCommandTerminal(
    runtimeTargetEnvironmentId(target),
    worktreeId,
    undefined,
    command,
    async () => {
      Object.assign(terminal, await windowsShellForObservedStore(target, worktreeId))
      const status = await callRuntimeRpc(target, 'accounts.kiroStatus', undefined, {
        abortableLocal: true,
        responseTimeoutMs: 60_000
      })
      if (status.state !== 'signedOut') {
        onStatusChanged()
        toast.error(
          translate(
            'accounts.kiro.signInChanged',
            'The Kiro CLI sign-in on this host changed. The card was refreshed.'
          )
        )
        throw new HostCommandCancelled()
      }
      return Object.keys(status.signInEnv).length === 0 ? undefined : status.signInEnv
    },
    terminal
  )
}
