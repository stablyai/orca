import { translate } from '@/i18n/i18n'
import {
  findFirstIndexedWorktree,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectWorktreeHostConnectionPhase } from '@/lib/workspace/ownership/worktree-host-connection-phase'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import type { ProjectWindowClaim } from '../../../../shared/window-ownership/window-claims'
import {
  canRunNativeChatSplitTarget,
  resolveActiveNativeChatSplitTarget,
  runActiveNativeChatSplit
} from '@/components/native-chat/pane/routing/native-chat-layout-actions'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { resolveActiveEditorReloadFileId } from './editor-reload-quick-action'
import type { AppState } from '@/store/types'
import type { LocalFileUrl } from '../../../../shared/file-links/html-file-url'
import type { Worktree } from '../../../../shared/worktree/types'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { NativeChatSplitDirection } from '@/components/native-chat/pane/routing/native-chat-pane-shortcut'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'

export type CmdJUnavailableReason =
  | 'loading'
  | 'no-active-workspace'
  | 'ssh-disconnected'
  | 'no-active-group'
  | 'no-active-chat'
  | 'client-action-unsupported'
  | 'project-window-unavailable'

export type CmdJQuickActionAvailability =
  | { available: true }
  | { available: false; reason: CmdJUnavailableReason }

export type CmdJActiveGroupSnapshot = {
  worktreeId: string
  groupId: string | null
}

export type CmdJQuickActionContext = {
  activeView: AppState['activeView']
  activeWorktreeId: string | null
  activeWorktree: Worktree | null
  isLoading: boolean
  sshStatus: SshConnectionStatus | null
  runtimeMode: 'local-desktop' | 'paired-web'
  managedBrowserCreationEnabled?: boolean
  activeGroupId: string | null
  /** The active project as a window claim, so the palette can pop it out like the sidebar can. */
  activeProjectClaim: ProjectWindowClaim | null
  openNewBrowserTab: (groupId: string, splitDirection?: TabSplitDirection) => Promise<void>
  openBrowserUrl: (groupId: string, target: string | LocalFileUrl) => Promise<void>
  openNewMarkdownFile: (groupId: string) => Promise<void>
  openNewTerminalTab: (groupId: string) => Promise<void>
  openCreateWorkspace: () => void
  deleteActiveWorkspace: () => void
  openAddQuickCommand: () => void
  canSplitActiveChat?: boolean
  splitActiveChat?: (direction: NativeChatSplitDirection) => boolean
  /** The active group's editor file that Reload File from Disk would act on, if any. */
  activeEditorReloadFileId?: string | null
}

export function resolveCmdJActiveGroupId(
  state: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string | null,
  snapshot?: CmdJActiveGroupSnapshot | null
): string | null {
  if (!worktreeId) {
    return null
  }
  const groups = state.groupsByWorktree[worktreeId] ?? []
  if (groups.length === 0) {
    return null
  }

  if (snapshot?.worktreeId === worktreeId) {
    if (snapshot.groupId && groups.some((group) => group.id === snapshot.groupId)) {
      return snapshot.groupId
    }
    return groups[0]?.id ?? null
  }

  const focusedGroupId = state.activeGroupIdByWorktree[worktreeId]
  if (focusedGroupId && groups.some((group) => group.id === focusedGroupId)) {
    return focusedGroupId
  }
  return groups[0]?.id ?? null
}

export function captureCmdJActiveGroupSnapshot(
  state: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string | null
): CmdJActiveGroupSnapshot | null {
  if (!worktreeId) {
    return null
  }
  return {
    worktreeId,
    groupId: resolveCmdJActiveGroupId(state, worktreeId)
  }
}

export function getWorkspaceScopedActionAvailability(
  ctx: Pick<
    CmdJQuickActionContext,
    'activeGroupId' | 'activeWorktreeId' | 'isLoading' | 'sshStatus'
  >
): CmdJQuickActionAvailability {
  if (!ctx.activeWorktreeId) {
    return { available: false, reason: 'no-active-workspace' }
  }
  if (ctx.isLoading) {
    return { available: false, reason: 'loading' }
  }
  if (ctx.sshStatus != null && ctx.sshStatus !== 'connected') {
    return { available: false, reason: 'ssh-disconnected' }
  }
  if (!ctx.activeGroupId) {
    return { available: false, reason: 'no-active-group' }
  }
  return { available: true }
}

export function getBrowserWorkspaceActionAvailability(
  ctx: CmdJQuickActionContext
): CmdJQuickActionAvailability {
  if (ctx.managedBrowserCreationEnabled === false) {
    return { available: false, reason: 'client-action-unsupported' }
  }
  return getWorkspaceScopedActionAvailability(ctx)
}

export function getCurrentWorkspaceActionAvailability(
  ctx: Pick<
    CmdJQuickActionContext,
    'activeView' | 'activeWorktreeId' | 'activeWorktree' | 'isLoading' | 'sshStatus'
  >
): CmdJQuickActionAvailability {
  if (ctx.activeView !== 'terminal' || !ctx.activeWorktreeId) {
    return { available: false, reason: 'no-active-workspace' }
  }
  if (ctx.isLoading) {
    return { available: false, reason: 'loading' }
  }
  // Why: folder workspaces have no Git worktree record, so runWorktreeDelete would silently no-op.
  if (!ctx.activeWorktree) {
    return { available: false, reason: 'no-active-workspace' }
  }
  if (ctx.sshStatus != null && ctx.sshStatus !== 'connected') {
    return { available: false, reason: 'ssh-disconnected' }
  }
  return { available: true }
}

/** Match the sidebar's project claim: the workspace host's repo row and its execution host. */
export function resolveActiveProjectClaim(
  state: Pick<AppState, 'repos'>,
  activeWorktree: Worktree | null
): ProjectWindowClaim | null {
  if (!activeWorktree?.repoId) {
    return null
  }
  const candidates = state.repos.filter((repo) => repo.id === activeWorktree.repoId)
  const executionHostId =
    getPaletteWorktreeExecutionHostId(activeWorktree) ?? LOCAL_EXECUTION_HOST_ID
  let repo =
    candidates.find((candidate) => getRepoExecutionHostId(candidate) === executionHostId) ?? null
  if (
    !repo &&
    !activeWorktree.runtimeOwnerEnvironmentId?.trim() &&
    parseExecutionHostId(executionHostId)?.kind === 'ssh'
  ) {
    const pairedRepos = candidates.filter(
      (candidate) => parseExecutionHostId(getRepoExecutionHostId(candidate))?.kind === 'runtime'
    )
    if (pairedRepos.length === 1) {
      repo = pairedRepos[0]
    }
  }
  return repo
    ? { kind: 'project', hostId: getRepoExecutionHostId(repo), repoId: activeWorktree.repoId }
    : null
}

export function buildCmdJQuickActionContext(args: {
  state: AppState
  activeGroupSnapshot: CmdJActiveGroupSnapshot | null
  openNewBrowserTab: (groupId: string, splitDirection?: TabSplitDirection) => Promise<void>
  openBrowserUrl: (groupId: string, target: string | LocalFileUrl) => Promise<void>
  openNewMarkdownFile: (groupId: string) => Promise<void>
  openNewTerminalTab: (groupId: string) => Promise<void>
  openCreateWorkspace: () => void
  deleteActiveWorkspace: () => void
  openAddQuickCommand: () => void
}): CmdJQuickActionContext {
  const activeWorktreeId = args.state.activeWorktreeId
  const worktreesByRepo = selectWorktreesByRepo(args.state)
  const activeWorktree = activeWorktreeId
    ? ((args.state.activeWorkspaceExecutionHostId
        ? findIndexedWorktreeOwnerForHost(
            worktreesByRepo,
            activeWorktreeId,
            args.state.activeWorkspaceExecutionHostId
          )
        : findFirstIndexedWorktree(worktreesByRepo, activeWorktreeId)) ?? null)
    : null
  const activeGroupId = resolveCmdJActiveGroupId(
    args.state,
    activeWorktreeId,
    args.activeGroupSnapshot
  )
  const isLoading = args.state.repos.length > 0 && Object.keys(worktreesByRepo).length === 0
  const runtimeMode =
    (globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__ &&
    args.state.settings?.activeRuntimeEnvironmentId?.trim()
      ? 'paired-web'
      : 'local-desktop'
  const statuses = readAppRuntimeStatuses()
  const managedBrowserCreationEnabled =
    getClientCreationActionPolicy(args.state, activeWorktreeId, statuses)['managed-browser']
      .state === 'enabled'
  const activeChatTarget =
    args.state.activeView === 'terminal'
      ? resolveActiveNativeChatSplitTarget(args.state, activeWorktreeId, activeGroupId)
      : null

  return {
    activeView: args.state.activeView,
    activeWorktreeId,
    activeWorktree,
    isLoading,
    sshStatus: selectWorktreeHostConnectionPhase(args.state, statuses, activeWorktree?.id ?? null)
      .publishedStatus,
    runtimeMode,
    managedBrowserCreationEnabled,
    activeGroupId,
    activeProjectClaim: resolveActiveProjectClaim(args.state, activeWorktree),
    openNewBrowserTab: args.openNewBrowserTab,
    openBrowserUrl: args.openBrowserUrl,
    openNewMarkdownFile: args.openNewMarkdownFile,
    openNewTerminalTab: args.openNewTerminalTab,
    openCreateWorkspace: args.openCreateWorkspace,
    deleteActiveWorkspace: args.deleteActiveWorkspace,
    openAddQuickCommand: args.openAddQuickCommand,
    canSplitActiveChat: canRunNativeChatSplitTarget(args.state, activeChatTarget),
    splitActiveChat: (direction) =>
      runActiveNativeChatSplit(activeWorktreeId, activeGroupId, direction),
    activeEditorReloadFileId: resolveActiveEditorReloadFileId(
      args.state,
      activeWorktreeId,
      activeGroupId
    )
  }
}

export function getUnavailableQuickActionMessage(
  actionTitle: string,
  reason: CmdJUnavailableReason
): string {
  // Quote the localized title instead of lowercasing it into the sentence.
  const options = { action: actionTitle }
  switch (reason) {
    case 'loading':
      return translate(
        'auto.components.cmdJ.quickActionUnavailable.workspaceLoading',
        'Can’t run “{{action}}” — workspace is still loading.',
        options
      )
    case 'no-active-workspace':
      return translate(
        'auto.components.cmdJ.quickActionUnavailable.noActiveWorkspace',
        'Can’t run “{{action}}” — no workspace is active.',
        options
      )
    case 'ssh-disconnected':
      return translate(
        'auto.components.cmdJ.quickActionUnavailable.workspaceDisconnected',
        'Can’t run “{{action}}” — workspace is disconnected.',
        options
      )
    case 'no-active-group':
      return translate(
        'auto.components.cmdJ.quickActionUnavailable.noTabGroup',
        'Can’t run “{{action}}” — no tab group is available.',
        options
      )
    case 'no-active-chat':
      return translate(
        'auto.components.cmdJ.quickActionUnavailable.noMovableChat',
        'Can’t run “{{action}}” — no movable chat is active.',
        options
      )
    case 'client-action-unsupported':
      return translate(
        'auto.components.cmdJ.quickActionUnavailable.clientUnsupported',
        'Can’t run “{{action}}” — this client and runtime do not support it.',
        options
      )
    case 'project-window-unavailable':
      return translate(
        'auto.components.cmdJ.quickActionUnavailable.projectWindowUnavailable',
        'Can’t run “{{action}}” — this project can’t be moved to its own window.',
        options
      )
  }
}
