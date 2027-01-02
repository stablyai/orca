import { pendingChatAccountOwner } from '@/lib/workspace/ownership/visible-account-surface'
import { workspaceTabs } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getWslDistroFromPath } from '@/runtime/hosts/preflight/local-preflight-context'
import { selectWslHostDistro } from '@/components/wsl-host-mark/WslHostMark'
import { resolvePaneWslDistro } from '@/components/terminal-pane/host-state/terminal-pane-wsl-distro'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import {
  selectWorktreesByRepo,
  selectFolderWorkspaces,
  selectDetectedWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  floatingWorkspaceToWorktree,
  isFloatingWorkspaceId
} from '#shared/workspace/identity/floating-workspace-worktree'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import {
  isProjectOwnedBot,
  resolveProjectBotPrimaryWorktree,
  resolveProjectBotWorkingDirectory
} from '#shared/bots/workspaces/project-bot'
import type { Bot } from '#shared/bot-types'
import { getDirectoryName } from '@/components/sidebar/workspace-card/controller/worktree-card-model'
import { createNativeChatTabOwnerSelector } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'
import { FILE_LINK_CONTEXT_INPUT_KEYS } from '../../links/actions/native-chat-file-link-context'
import { findNativeChatMovedCheckout } from '../../pane/routing/native-chat-moved-checkout'
import { resolveNativeChatTabDirectory } from '../../pane/routing/native-chat-tab-directory'
import type { AppState } from '@/store/types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'

const OWNER_CONTEXT_INPUT_KEYS = FILE_LINK_CONTEXT_INPUT_KEYS.filter(
  (key) =>
    key !== 'settings' &&
    key !== 'runtimeEnvironments' &&
    key !== 'activeWorktreeId' &&
    key !== 'activeWorkspaceExecutionHostId'
)

export type NativeChatComposerWorkspaceTarget = Pick<
  NativeChatStructuredComposerTransport,
  'worktreeId' | 'runtimeEnvironmentId' | 'pendingCreationId'
>

export type NativeChatComposerProjectBot = Pick<Bot, 'projectId' | 'projectOwned'> & {
  hostId: ExecutionHostId
}

type ComposerPresentation = {
  ownerWorktreeId?: string
  worktreeId?: string
  repoId?: string
  hostId?: ExecutionHostId
  machine?: string
  checkout?: string
  kind?: 'folder' | 'main' | 'worktree'
  path?: string
  branch?: string
  head?: string
}

function resolveComposerProjectBotTarget(args: {
  projectBot: NativeChatComposerProjectBot | null
  state: Pick<AppState, 'projects' | 'projectHostSetups' | 'repos'>
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  host: ExecutionHostId | null | undefined
  rawRow: ReturnType<typeof findKnownWorktreeById>
  rawPath: string | null
}): {
  row: ReturnType<typeof findKnownWorktreeById>
  repo: Repo | null | undefined
  path: string | null
  fallbackPath: string | null
} {
  const { projectBot, state, worktreesByRepo, host, rawRow, rawPath } = args
  if (projectBot) {
    const primary = resolveProjectBotPrimaryWorktree({
      bot: projectBot,
      projects: state.projects,
      projectHostSetups: state.projectHostSetups,
      repos: state.repos,
      worktreesByRepo,
      sameHostOnly: true
    })
    if (primary) {
      return {
        row: primary.worktree,
        repo: primary.repo,
        path: primary.worktree.path,
        fallbackPath: null
      }
    }
    const fallbackPath = resolveProjectBotWorkingDirectory({
      bot: projectBot,
      projects: state.projects,
      projectHostSetups: state.projectHostSetups,
      repos: state.repos,
      hostId: host && !isUnresolvedOwnerHostId(host) ? host : projectBot.hostId
    })
    if (fallbackPath) {
      return { row: rawRow, repo: undefined, path: fallbackPath, fallbackPath }
    }
  }
  const repo = rawRow
    ? findIndexedRepoOwnerForHost(state.repos, rawRow.repoId, host ?? 'local')
    : undefined
  return { row: rawRow, repo, path: rawPath, fallbackPath: null }
}

function buildComposerPresentation(args: {
  ownerWorktreeId: string | null | undefined
  row: ReturnType<typeof findKnownWorktreeById>
  repo: Repo | null | undefined
  path: string | null
  fallbackPath: string | null
}): ComposerPresentation {
  const { ownerWorktreeId, row, repo, path, fallbackPath } = args
  if (fallbackPath) {
    return {
      ownerWorktreeId: ownerWorktreeId ?? undefined,
      worktreeId: row?.id,
      checkout: getDirectoryName(fallbackPath),
      kind: 'folder',
      path: fallbackPath
    }
  }
  const kind = row
    ? (repo && isFolderRepo(repo)) ||
      parseWorkspaceKey(physicalWorkspaceOf(row.id))?.type === 'folder' ||
      isFloatingWorkspaceId(row.id)
      ? 'folder'
      : row.isMainWorktree
        ? 'main'
        : 'worktree'
    : undefined
  const identity = row
    ? getWorktreeGitIdentityDisplay({ branch: row.branch, head: row.head })
    : null
  const rawBranch = row?.branch?.replace(/^refs\/heads\//, '')
  const repoName = repo?.displayName?.trim()
  // Show the repo name when an unpinned checkout label duplicates the branch beside the branch picker.
  const checkout =
    kind &&
    kind !== 'folder' &&
    identity?.kind === 'branch' &&
    rawBranch === identity.branchName &&
    row?.displayNameMode !== 'fixed' &&
    row?.displayName === rawBranch &&
    repoName &&
    repoName !== identity.branchName
      ? repoName
      : row?.displayName
  return {
    ownerWorktreeId: ownerWorktreeId ?? undefined,
    worktreeId: row?.id,
    repoId: repo?.id,
    checkout,
    kind,
    path: path ?? undefined,
    branch: row?.branch,
    head: row?.head
  }
}

export function createNativeChatComposerWorkspaceSelector(
  tabId: string,
  target?: NativeChatComposerWorkspaceTarget,
  pendingCreationId?: string,
  projectBot?: NativeChatComposerProjectBot | null
) {
  const creationId = pendingCreationId ?? target?.pendingCreationId
  const selectOwner = createNativeChatTabOwnerSelector(tabId)
  let unifiedBucket: ReturnType<typeof workspaceTabs>
  let tabHost: ExecutionHostId | undefined
  let inputs: unknown[] | undefined
  let context: ComposerWorkspaceContext = {}
  let runtimeSource: AppState['runtimeEnvironments']
  let runtimeIds: string[] = []
  const selectMachine = createComposerMachineSelector(!target)
  let presentation: ComposerPresentation = {}
  return (state: AppState) => {
    const pendingOwner = creationId ? pendingChatAccountOwner(state, creationId) : undefined
    // The pending transport points at the source checkout until the new workspace is published.
    const worktreeId = creationId
      ? state.pendingWorktreeCreations[creationId]?.worktreeId
      : (target?.worktreeId ?? selectOwner(state))
    const unified = worktreeId ? workspaceTabs(state.unifiedTabsByWorktree, worktreeId) : undefined
    if (unifiedBucket !== unified) {
      tabHost = unified?.find((tab) => tab.id === tabId)?.executionHostId
      unifiedBucket = unified
    }
    // A structured transport's null environment positively identifies this host.
    const explicitHost = pendingOwner
      ? (pendingOwner.hostId ?? undefined)
      : target
        ? target.runtimeEnvironmentId
          ? toRuntimeExecutionHostId(target.runtimeEnvironmentId)
          : 'local'
        : tabHost
    const worktreesByRepo = selectWorktreesByRepo(state)
    const catalog = {
      repos: state.repos,
      projectGroups: state.projectGroups,
      worktreesByRepo,
      folderWorkspaces: selectFolderWorkspaces(state),
      detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
      floatingWorkspacePath: state.floatingWorkspacePath
    }
    if (!explicitHost && runtimeSource !== state.runtimeEnvironments) {
      runtimeSource = state.runtimeEnvironments
      const ids = runtimeSource.map((entry) => entry.id)
      if (ids.length !== runtimeIds.length || ids.some((id, index) => id !== runtimeIds[index])) {
        runtimeIds = ids
      }
    }
    const activeProjectBot = projectBot && isProjectOwnedBot(projectBot) ? projectBot : null
    const next = [
      worktreeId,
      explicitHost,
      pendingOwner?.hostId,
      unified,
      state.structuredSessionLaunchDirectoryByTabId[tabId],
      ...Object.values(catalog),
      ...(activeProjectBot ? [state.projects, state.projectHostSetups] : []),
      // Names and connection status cannot change a chat's catalog address.
      ...(explicitHost
        ? []
        : [
            state.activeWorktreeId === worktreeId ? state.activeWorkspaceExecutionHostId : null,
            runtimeIds,
            ...OWNER_CONTEXT_INPUT_KEYS.map((key) => state[key])
          ])
    ]
    if (!inputs || next.some((input, index) => input !== inputs?.[index])) {
      inputs = next
      const host = pendingOwner
        ? pendingOwner.hostId
        : (explicitHost ?? getKnownExecutionHostIdForWorktree(state, worktreeId))
      const { path: rawPath, row: rawRow } = worktreeId
        ? resolveComposerCheckout(state, catalog, tabId, worktreeId, host)
        : {}
      const resolved = resolveComposerProjectBotTarget({
        projectBot: activeProjectBot,
        state,
        worktreesByRepo,
        host,
        rawRow,
        rawPath: rawPath ?? null
      })
      context = {
        host: host && !isUnresolvedOwnerHostId(host) ? host : undefined,
        row: resolved.row,
        repo: resolved.repo,
        path: resolved.path ?? undefined
      }
      presentation = buildComposerPresentation({
        ownerWorktreeId: worktreeId,
        ...resolved
      })
    }
    const machine = selectMachine(state, context)
    if (presentation.hostId !== context.host || presentation.machine !== machine) {
      presentation = { ...presentation, hostId: context.host, machine }
    }
    return presentation
  }
}

function resolveComposerCheckout(
  state: AppState,
  catalog: Parameters<typeof findKnownWorktreeById>[0],
  tabId: string,
  worktreeId: string,
  host: ExecutionHostId | null | undefined
): Pick<ComposerWorkspaceContext, 'path' | 'row'> {
  // A moved chat's agent still works in the checkout it started in.
  const moved = findNativeChatMovedCheckout(state, tabId, worktreeId, host ?? null)
  if (moved) {
    return { path: moved.path, row: moved }
  }
  const path = resolveNativeChatTabDirectory(state, tabId, worktreeId, host)
  if (!path) {
    return {}
  }
  return {
    path,
    row: isFloatingWorkspaceId(worktreeId)
      ? floatingWorkspaceToWorktree(path)
      : findKnownWorktreeById(catalog, worktreeId, host ?? undefined)
  }
}

type ComposerWorkspaceContext = {
  host?: ExecutionHostId
  row?: ReturnType<typeof findKnownWorktreeById>
  repo?: Repo | null
  path?: string
}

function createComposerMachineSelector(terminalBacked: boolean) {
  let runtimeSource: AppState['runtimeEnvironments']
  let environmentHost: ExecutionHostId | undefined
  let environment: AppState['runtimeEnvironments'][number] | undefined
  let machineInputs: unknown[] | undefined
  let machine: string | undefined
  return (state: AppState, context: ComposerWorkspaceContext): string | undefined => {
    const { host, row, repo, path } = context
    const parsed = host ? parseExecutionHostId(host) : null
    if (runtimeSource !== state.runtimeEnvironments || environmentHost !== host) {
      runtimeSource = state.runtimeEnvironments
      environmentHost = host
      environment =
        parsed?.kind === 'runtime'
          ? runtimeSource.find((entry) => entry.id === parsed.environmentId)
          : undefined
    }
    const override = host ? getHostSettingOverride(state.settings, host, 'displayLabel') : undefined
    const label =
      host && parsed?.kind === 'ssh'
        ? selectExecutionHostDisplayLabel(state, host, {
            sshEnvironmentId: row?.runtimeOwnerEnvironmentId
          })
        : undefined
    const localRuntime = host === 'local' && terminalBacked
    const nextMachine = [
      context,
      override,
      label,
      environment,
      host === 'local' ? state.settings?.machineName : undefined,
      ...(localRuntime
        ? [
            state.projects,
            state.settings?.localWindowsRuntimeDefault,
            state.settings?.localAgentRuntime,
            state.settings?.localAgentWslDistro,
            state.settings?.terminalWindowsShell,
            state.settings?.terminalWindowsWslDistro
          ]
        : [])
    ]
    if (!machineInputs || nextMachine.some((input, index) => input !== machineInputs?.[index])) {
      machineInputs = nextMachine
      const distro =
        host && parsed?.kind === 'runtime'
          ? selectWslHostDistro({ runtimeEnvironments: environment ? [environment] : [] }, host)
          : localRuntime
            ? row && repo && path && !isFloatingWorkspaceId(row.id)
              ? resolvePaneWslDistro(state, row.id, path, { worktree: row, repo })
              : getWslDistroFromPath(path)
            : null
      machine =
        distro ??
        override ??
        (host === 'local'
          ? state.settings?.machineName
          : (label ??
            (host
              ? selectExecutionHostDisplayLabel(
                  { ...state, runtimeEnvironments: environment ? [environment] : [] },
                  host
                )
              : undefined)))
    }
    return machine
  }
}
