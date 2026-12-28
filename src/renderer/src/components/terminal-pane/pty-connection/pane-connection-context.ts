import {
  resolveTerminalPaneOwnerContext,
  type TerminalPaneOwnerContext
} from '../host-state/terminal-pane-owner-context'
import type { AppState } from '@/store/types'
import {
  resolveTerminalWorktreeRoute,
  type TerminalWorktreeRoute
} from '@/lib/workspace/ownership/terminal-worktree-route'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isEphemeralSetupTerminalWorktreeId } from '../../../../../shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { isLocalExecutionHost } from '../../../../../shared/execution-host/execution-host'
import { isTerminalWritePipelineCertifiedDead } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { settleTerminalPaneRecovery } from '../render-health/recovery/terminal-pane-recovery'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import type { PaneSessionBase } from './pane-session-field-groups'

export type PaneConnectionContext = {
  restoredPtyIdForTransport: string | null
  terminalWorktreeRoute: TerminalWorktreeRoute | null
  ownerContext: TerminalPaneOwnerContext
  folderWorkspace: TerminalPaneOwnerContext['folderWorkspace']
  workspaceEnv: {
    ORCA_WORKSPACE_ID: string
    ORCA_PROJECT_GROUP_ID?: string
    ORCA_WORKSPACE_ROOT?: string
  }
  paneIdentityEnv: Record<string, string>
  paneEnv: Record<string, string>
  worktree: TerminalPaneOwnerContext['worktree']
  worktreeConnectionId: string | null | undefined
  tab: TerminalPaneOwnerContext['tab']
  terminalOwnerUnresolved: boolean
  runtimeEnvironmentId: string | null
  hostAgnosticTerminalWorktree: boolean
  worktreeProvesLocalHost: boolean
  connectionOwnerHydrating: boolean
  unservedSshTargetId: string | null
  pendingSpawnKey: string
  settlePaneAttachAttempt: (status: 'success' | 'failed' | 'timed-out') => void
  withdrawHealedRecoveryOffer: () => void
}

type PaneConnectionContextSession = PaneSessionBase &
  PaneConnectionContext &
  Pick<
    ConnectPanePtySession,
    | 'launchToken'
    | 'paneStartup'
    | 'tabGeneration'
    | 'terminalRecoveryGeneration'
    | 'terminalRecoveryInstance'
  >

export function initializePaneConnectionContext(
  session: PaneConnectionContextSession,
  initialState: AppState
): void {
  session.restoredPtyIdForTransport =
    session.deps.restoredLeafId && session.deps.restoredPtyIdByLeafId
      ? (session.deps.restoredPtyIdByLeafId[session.deps.restoredLeafId] ?? null)
      : null
  session.terminalWorktreeRoute = resolveTerminalWorktreeRoute(
    initialState,
    session.deps.worktreeId
  )
  session.ownerContext = resolveTerminalPaneOwnerContext(
    initialState,
    session.deps.worktreeId,
    session.deps.tabId,
    session.terminalWorktreeRoute,
    session.restoredPtyIdForTransport
  )
  session.folderWorkspace = session.ownerContext.folderWorkspace
  session.workspaceEnv = { ORCA_WORKSPACE_ID: session.deps.worktreeId }
  if (session.folderWorkspace) {
    session.workspaceEnv.ORCA_PROJECT_GROUP_ID = session.folderWorkspace.projectGroupId
    session.workspaceEnv.ORCA_WORKSPACE_ROOT = session.folderWorkspace.folderPath
  }
  // Inject opaque ORCA_PANE_KEY matching tabId:leafId so global hooks can attribute callbacks without cwd lookup.
  session.paneIdentityEnv = {
    ...session.workspaceEnv,
    ORCA_PANE_KEY: session.cacheKey,
    ORCA_TAB_ID: session.deps.tabId,
    ORCA_WORKTREE_ID: session.deps.worktreeId,
    ...(session.launchToken ? { ORCA_AGENT_LAUNCH_TOKEN: session.launchToken } : {})
  }
  session.paneEnv = {
    ...session.paneStartup?.env,
    ...session.paneIdentityEnv
  }

  session.worktree = session.ownerContext.worktree
  session.worktreeConnectionId = session.ownerContext.connectionId
  session.tab = session.ownerContext.tab
  session.terminalWorktreeRoute = session.ownerContext.route
  session.terminalOwnerUnresolved = session.ownerContext.unresolved
  session.runtimeEnvironmentId = session.ownerContext.runtimeEnvironmentId
  // Why: host-agnostic synthetic ids (floating terminal, inline setup panels) have no repo
  // row by design, and a worktree row stamped 'local' proves its host on its own — both are
  // resolved-local, not pending hydration (#10151). Only when nothing names the host does
  // `undefined` mean the repo hasn't merged yet; coalescing that to null would fail-open a
  // remote cwd onto the local daemon (ENOENT on Docker SSH paths).
  session.hostAgnosticTerminalWorktree =
    session.deps.worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    isEphemeralSetupTerminalWorktreeId(session.deps.worktreeId)
  session.worktreeProvesLocalHost =
    isLocalExecutionHost(session.worktree?.hostId) ||
    (session.ownerContext.selectedHost?.kind === 'local' && !!session.worktree)
  session.connectionOwnerHydrating =
    !session.terminalOwnerUnresolved &&
    !session.hostAgnosticTerminalWorktree &&
    !session.worktreeProvesLocalHost &&
    session.runtimeEnvironmentId === null &&
    session.worktreeConnectionId === undefined
  // HUB-nested SSH identity grants no direct dial authority; unconverted relay rows wait for the overlay to convert and remount.
  session.unservedSshTargetId =
    !session.terminalOwnerUnresolved &&
    !session.connectionOwnerHydrating &&
    session.runtimeEnvironmentId === null
      ? (session.worktreeConnectionId ?? null)
      : null
  // Recovery generations cannot join replaced spawns; StrictMode preserves generation and may share in-flight work.
  session.pendingSpawnKey = JSON.stringify([session.cacheKey, session.tabGeneration])
  session.settlePaneAttachAttempt = (status: 'success' | 'failed' | 'timed-out'): void => {
    // cacheKey is makePaneKey(tabId, leafId): the stable identity a split sibling does not share.
    settleTerminalPaneRecovery(session.deps.tabId, session.terminalRecoveryGeneration, status, {
      paneKey: session.cacheKey
    })
    if (status === 'success') {
      session.withdrawHealedRecoveryOffer()
    }
  }
  session.withdrawHealedRecoveryOffer = (): void => {
    // Why: a rebind heals lost input, but an xterm that stopped parsing still needs the remount.
    if (!isTerminalWritePipelineCertifiedDead(session.pane.terminal)) {
      session.terminalRecoveryInstance.withdrawManualOffer()
    }
  }
}
