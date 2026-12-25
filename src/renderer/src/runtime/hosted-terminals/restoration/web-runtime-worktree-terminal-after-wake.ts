import { launchAgentInWebHostTab } from '@/lib/agent-session/launch/new-tab/launch-agent-web-host-tab'
import { useAppStore } from '@/store/index'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { createWebRuntimeSessionTerminal } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { isWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { getLastKnownHostTerminalTabCount } from '@/runtime/web-session-tabs-sync/tracking/tracking-lifecycle'
import {
  beginWebRuntimeWakeTerminalRespawn,
  endWebRuntimeWakeTerminalRespawn
} from '@/runtime/hosted-terminals/restoration/web-runtime-wake-terminal-respawn'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { hasStructuredAgentLaunchInWorktree } from '@/lib/agent-session/launch/structured-agent-session-launch-status'
import { isEmptyWorkspaceDefaultSurfacePending } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import {
  seedEmptyServerWorkspaceSurface,
  serverWorkspaceAwaitsFirstSurface,
  takeServerWorkspaceUserOpen
} from '@/runtime/web-session-tabs-sync/initial-terminal/empty-server-workspace-default-surface'
import { toast } from 'sonner'
import { shouldSeedDefaultSurface } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { SESSION_TABS_EMPTY_WORKTREE_ANSWER_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { isWebRuntimeInitialTerminalBootstrapInFlight } from '@/runtime/web-session-tabs-sync/initial-terminal/web-runtime-initial-terminal-bootstrap'

export function ensureWebRuntimeWorktreeTerminalAfterWake(
  worktreeId: string,
  opts?: {
    runtimeEnvironmentId?: string | null
    startup?: WorktreeStartupPayload
    agent?: TuiAgent | null
    activate?: boolean
    /** The caller knows an unlisted workspace is empty: it just created it, or the host never answers. */
    unknownHostCountIsEmpty?: boolean
    /** A user-open activation: an empty workspace opens the default chat and an emptied one reseeds. */
    seedUserDefaultSurface?: boolean
  }
): boolean {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(worktreeId)
  if (!worktree) {
    return false
  }
  const runtimeEnvironmentId =
    opts && 'runtimeEnvironmentId' in opts
      ? (opts.runtimeEnvironmentId ?? null)
      : runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  if (!runtimeEnvironmentId || !isWebRuntimeSessionActive(runtimeEnvironmentId)) {
    return false
  }

  const tabs = state.tabsByWorktree[worktreeId] ?? []
  const launchAgent = opts?.startup?.launchAgent ?? opts?.agent ?? undefined
  if (
    launchAgent &&
    tabs.some(
      (tab) =>
        tab.launchAgent === launchAgent &&
        (isWebTerminalSurfaceTabId(tab.id) || tabHasLivePty(state.ptyIdsByTabId, tab.id))
    )
  ) {
    return false
  }

  if (!launchAgent) {
    const hasLivePty = tabs.some((tab) => tabHasLivePty(state.ptyIdsByTabId, tab.id))
    // Why: a default-chat wait or launch already owns this workspace's first surface.
    if (
      hasLivePty ||
      (!opts?.startup &&
        (isEmptyWorkspaceDefaultSurfacePending(worktreeId) ||
          hasStructuredAgentLaunchInWorktree(worktreeId)))
    ) {
      return false
    }

    const hasMirroredHostTabs = tabs.some((tab) => isWebTerminalSurfaceTabId(tab.id))
    if (hasMirroredHostTabs) {
      // Why: the host session still owns these tabs — wait for the mirror to repopulate PTY handles instead of duplicating a terminal.
      return false
    }

    const hostTerminalTabCount =
      getLastKnownHostTerminalTabCount(runtimeEnvironmentId, worktreeId) ??
      (opts?.unknownHostCountIsEmpty ? 0 : null)
    if (hostTerminalTabCount !== null && hostTerminalTabCount > 0) {
      return false
    }
    if (hostTerminalTabCount === null && !opts?.startup) {
      // Unlisted hosts cannot answer yet; their first real list seeds emptiness. Keep the capability gate until all supported hosts advertise it.
      void runtimeEnvironmentSupportsCapability(
        runtimeEnvironmentId,
        SESSION_TABS_EMPTY_WORKTREE_ANSWER_RUNTIME_CAPABILITY
      )
        .catch(() => false)
        .then((hostAnswersLater) => {
          if (!hostAnswersLater) {
            ensureWebRuntimeWorktreeTerminalAfterWake(worktreeId, {
              ...opts,
              runtimeEnvironmentId,
              unknownHostCountIsEmpty: true
            })
          }
        })
        .catch((error) => {
          console.error('web runtime terminal after wake failed', worktreeId, error)
        })
      return false
    }

    const { renderableTabCount } = state.reconcileWorktreeTabModel(worktreeId)
    if (tabs.length === 0) {
      if (
        !shouldSeedDefaultSurface(
          worktreeId,
          renderableTabCount,
          Object.hasOwn(state.tabsByWorktree, worktreeId) && !opts?.seedUserDefaultSurface
        )
      ) {
        return false
      }
    } else if (renderableTabCount === 0) {
      return false
    }
  }

  // The update seeder's bootstrap latch, including awaiting-mirror, already requested this empty workspace's shell.
  if (
    !opts?.startup &&
    !launchAgent &&
    tabs.length === 0 &&
    isWebRuntimeInitialTerminalBootstrapInFlight(runtimeEnvironmentId, worktreeId)
  ) {
    return false
  }

  if (!beginWebRuntimeWakeTerminalRespawn(worktreeId)) {
    return false
  }

  const startup = opts?.startup
  if (!startup && !launchAgent) {
    // Why: only an empty workspace's user open may swap the shell for the default chat.
    const userOpened =
      tabs.length === 0 && !!opts?.seedUserDefaultSurface && takeServerWorkspaceUserOpen(worktreeId)
    void seedEmptyServerWorkspaceSurface(worktreeId, {
      userOpened,
      // Why: a switch during the preference wait must not open this workspace's chat behind the one the user selected.
      stillEmpty: () =>
        useAppStore.getState().activeWorktreeId === worktreeId &&
        serverWorkspaceAwaitsFirstSurface(worktreeId),
      seedShell: () => createWakeShell(worktreeId, runtimeEnvironmentId, opts?.activate !== false)
    })
      .catch((error) => {
        console.error('web runtime default surface failed', worktreeId, error)
      })
      .finally(() => {
        endWebRuntimeWakeTerminalRespawn(worktreeId)
      })
    return true
  }
  // Why: sleep keeps tab rows but terminal.stop clears host PTYs, while a failed create receipt leaves a selected agent with no host surface.
  const creation =
    startup?.freshAgentLaunch && launchAgent
      ? launchAgentInWebHostTab({
          ...startup.freshAgentLaunch,
          submitFollowup: true,
          agent: launchAgent,
          environmentId: runtimeEnvironmentId,
          worktreeId,
          activate: opts?.activate !== false,
          selectWorktree: false
        }).then((result) => result.outcome)
      : createWakeTerminal({
          worktreeId,
          environmentId: runtimeEnvironmentId,
          ...(startup
            ? {
                command: startup.command,
                ...(startup.env ? { env: startup.env } : {}),
                ...(startup.launchConfig ? { launchConfig: startup.launchConfig } : {}),
                ...(startup.launchToken ? { launchToken: startup.launchToken } : {}),
                ...(launchAgent ? { launchAgent, preparedAgentCommand: true } : {}),
                ...(startup.startupCommandDelivery
                  ? { startupCommandDelivery: startup.startupCommandDelivery }
                  : {})
              }
            : launchAgent
              ? { agent: launchAgent }
              : {}),
          activate: opts?.activate !== false,
          selectWorktree: false
        })
  void creation
    .then((outcome) => {
      if (outcome.status === 'failed' && !startup?.freshAgentLaunch) {
        toast.error(outcome.message, {
          id: `web-runtime-worktree-terminal:${runtimeEnvironmentId}:${worktreeId}`
        })
      }
    })
    .finally(() => {
      endWebRuntimeWakeTerminalRespawn(worktreeId)
    })
  return true
}

// This flow toasts every failure itself, including a disconnected host.
function createWakeTerminal(
  params: Parameters<typeof createWebRuntimeSessionTerminal>[0]
): ReturnType<typeof createWebRuntimeSessionTerminal> {
  return createWebRuntimeSessionTerminal(params, { notifyFailure: false })
}

async function createWakeShell(
  worktreeId: string,
  environmentId: string,
  activate: boolean
): Promise<boolean> {
  const outcome = await createWakeTerminal({
    worktreeId,
    environmentId,
    activate,
    selectWorktree: false
  })
  if (outcome.status === 'failed') {
    toast.error(outcome.message, {
      id: `web-runtime-worktree-terminal:${environmentId}:${worktreeId}`
    })
    return false
  }
  return true
}
