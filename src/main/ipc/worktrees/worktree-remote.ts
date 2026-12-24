import { readableWslDistroHoldText } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { canCheckoutExistingLocalBranch } from '../../runtime/workspaces/creation/runtime-worktree-create-git'
import { resolveTaskFolderForCheckout } from '../../runtime/workspaces/task-folder/task-folder-initial-commits'
import { assertTaskFolderGitMembersShareRootFilesystem } from '../../runtime/workspaces/task-folder/task-folder-wsl-member-placement'
/* eslint-disable max-lines */

import { worktreeCreateGit } from '../../git/worktrees/creation/worktree-create-git-executor'
import { releaseForgottenWorktreePaths } from './removal/forgotten-worktree-paths'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'
import {
  broadcastToFullWindowsOrFallback,
  type BroadcastableWindow
} from '../../host/full-window-broadcast-port'
import { existsSync } from 'node:fs'
import { rmdir } from 'node:fs/promises'
import { join as joinPath } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  cleanupCompanionMembersForWorktree,
  materializeCompanionMembersForWorktree,
  resolveProjectPrimaryMembersForWorktree
} from '../../runtime/workspaces/task-folder/project-worktree-companion-members'
import { taskFolderAnchorBases } from '../../runtime/workspaces/task-folder/task-folder-git'
import {
  buildChainedTaskFolderSetupScript,
  resolveTrustedCompanionSetupSteps
} from '../../runtime/workspaces/task-folder/companion-setup-script'
import type { Store } from '../../persistence/loading-store/store'
import type { WorktreeMetaCreateMutation } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  CreateWorktreeArgs,
  CreateWorktreeProgressEvent,
  CreateWorktreeResult,
  SetupTrustMismatch,
  WorktreeCheckoutProgress,
  WorktreeCreateBaseFallback
} from '../../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { WorkspaceLineage } from '../../../shared/worktree/lineage-types'
import type {
  AutomationWorkspaceProvenance,
  CliWorkspaceProvenance,
  GitPushTarget,
  Worktree
} from '../../../shared/worktree/types'
import { getLocalGitHubPrForBranch } from '../../github/client/lookup/local-worktree-branch-pr'
import { isGitHubHostAuthenticated } from '../../github/repositories/github-enterprise-repository'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { addSparseWorktree } from '../../git/worktrees/creation/worktree-sparse-add'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import type {
  AddWorktreeOptions,
  VerifiedWorktreeBase,
  AddWorktreeResult
} from '../../git/worktrees/worktree-operation-options'
import {
  consumePreparedWorktreeCreate,
  type PreparationRearmHolder
} from '../../workspaces/creation/preparation/worktree-create-preparation'
import {
  BranchNamespaceConflictError,
  getBranchConflictKind,
  getBranchConflictKindStrict,
  resolveBranchConflictOrFlatten
} from '../../git/refs/resolution/repo-branch-conflict'
import { readDefaultBaseRefWithLocalGit } from '../../git/refs/resolution/repo-default-base-ref'
import { WorktreeCreateCollisionError } from '../../../shared/new-workspace/worktree-create-collision'
import { resolveLocalGitUsername } from '../../git/repositories/git-username'
import {
  hasLocalWorktreeBaseRef,
  isTrackingCandidateFallbackUsable,
  probeLocalExactCommitRef,
  probeLocalWorktreeBaseRef,
  resolveExactLocalBranchRef
} from '../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveWorktreeCreateBase } from '../../workspaces/creation/worktree-create-base'
import type { ForgeProviderId } from '../../source-control/forge-provider'
import { validateGitPushTarget } from '../../git/remotes/push-target-validation'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../../runtime/repositories/runtime-remote-fetch-controller'
import { resolveRemoteOnlyBase } from '../../runtime/repositories/remote-tracking-base-resolution'
import { staleRemoteTrackingBaseWarning } from '../../runtime/repositories/runtime-remote-tracking-base-fetch'
import { getProjectHostSetupWorktreeMeta } from '../../../shared/project/host-setup/project-host-setup-lookup'
import { getEffectiveHooksAsync, loadHooksAsync } from '../../workspace-hooks/hooks'
import {
  createSetupRunnerScript,
  resolveSetupScriptRunner,
  resolveSetupRunnerShellAsync
} from '../../workspace-hooks/worktree-runner-script'
import {
  getDefaultTabsLaunch,
  getEffectiveHooksFromConfig,
  shouldRunSetupForCreate
} from '../../workspace-hooks/effective-hook-config'
import {
  checkCreatedWorktreeSetupTrust,
  defaultTabsWithoutCommands,
  sharedSetupLacksApproval
} from '../../workspace-hooks/created-worktree-setup-trust'
import { getCommittedStoreTrustedOrcaHooks } from '../../runtime/client/mutate-trusted-orca-hooks'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { notifyWorktreesChanged } from './worktree-change-notifications'
import {
  extendOrcaWorktreeSettle,
  runOrcaWorktreeMutation
} from './listing/orca-worktree-mutation-echo'

type CreateWorktreeArgsWithSystemProvenance = CreateWorktreeArgs & {
  automationProvenance?: AutomationWorkspaceProvenance
  cliProvenance?: CliWorkspaceProvenance
}
import {
  getWorktreeNameGitPlatform,
  sanitizeWorktreeName,
  sanitizeWorktreeBranchName,
  computeWorktreePath,
  computeWorkspaceRootAsync,
  ensurePathWithinWorkspace,
  getWorktreeCreationLayout,
  getWorktreePathSettings
} from './paths/worktree-logic'
import {
  resolveWorktreeCreateDisplayNameRequest,
  resolveWorktreeCreateDisplayNameMeta
} from './creation/worktree-display-name'
import { computeValidatedBranchName } from './creation/worktree-branch-name'
import { mergeWorktree } from './metadata/worktree-metadata-merge'
import { resolveCreatedWorktree } from './creation/created-worktree-reconciliation'
import { notifyLineageRepos } from '../../workspaces/catalog/worktree-lineage-change-notification'
import { composeWorktreeId, getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { BranchPrefixSettings } from '../../../shared/git/branches/branch-prefix'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { sharesWorktreeLineageBoundary } from '../../../shared/worktree/lineage/resolved-worktree-lineage'
import { CrossStoreParentRefSchema } from '../../../shared/rpc-contract/workspaces/cross-store-parent-params'
import { assertParentInAnotherStore } from '../../runtime/workspaces/lineage/cross-store-parent-store-check'
import {
  crossStoreManualLineage,
  recordCreatedWorktreeLineage
} from '../../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import type { WorktreeLineageResolution } from '../../runtime/workspaces/lineage/runtime-worktree-lineage-resolution'
import {
  cleanupUnusedWorktreePushTargetRemoteWithExec,
  referencesPushTargetRemote,
  type GitRemoteExec,
  type WorktreePushTargetStore
} from '../../git/remotes/worktree-push-target-cleanup'
import {
  cleanupRemoteExec,
  reconcileOrphanedPrRemotes
} from '../../git/remotes/worktree-push-target-reconciliation'
import {
  configureCreatedWorktreePushTargetWithExec,
  prepareWorktreePushTargetWithExec,
  remoteAlreadyMatchesUrl,
  restoreUpstreamAfterMaterialize
} from '../../git/remotes/worktree-push-target-setup'
import { pushTargetWithLocalBranch } from '../../git/remotes/worktree-push-target-ownership'
import {
  buildNarrowForkFetchRefspec,
  ensureRemoteTracksBranchNarrowly,
  forkRemoteTrackingRefExists
} from '../../git/refs/fork-remotes/fork-remote-refspec'
import { migrateForkRemoteRefspecs } from '../../git/remotes/worktree-push-target-refspec-migration'
import {
  registerCreatedWorktreeRoot,
  registerWorktreeRootsForRepo
} from './removal/registered-worktree-roots-cache'
import {
  createWorktreeCopiedPaths,
  createWorktreeLinkedPaths,
  createWorktreeSharedPaths
} from './linked-paths/worktree-symlinks'
import { formatWorktreeIncludeCopyWarning } from './linked-paths/worktree-include-copy-budget'
import { resolveWorktreeIncludePaths } from '../../git/worktrees/content-paths/worktree-include-file'
import { resolveWorktreeSharedDirectories } from '../../git/worktrees/content-paths/worktree-shared-directories'
import { normalizeSparseDirectories } from '../repos/sparse-checkout-directories'
import { attributedSparsePresetId } from '../repos/sparse-preset-attribution'
import {
  buildSetupRunnerCommand,
  getSetupRunnerCommandPlatformForPath
} from '../../../shared/agent-launch/startup/setup-runner-command'
import { createSequencedSetupAgentCommands } from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  createWorktreeCreateTimingRecorder,
  localWorktreeCreateExecutionHost,
  type WorktreeCreateTimingRecorder
} from '../../workspaces/creation/worktree-create-timing'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions,
  getWorktreeCreationMirrorDistro
} from '../../workspaces/execution-host/project-runtime-git-options'
import {
  getBranchNameOverrideCandidate,
  getGeneratedWorktreeCreateCandidate,
  getSuffixAfterHighestTakenBranch,
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../../workspaces/creation/worktree-create-candidates'
import { isGeneratedWorktreeCreateName } from '../../../shared/new-workspace/worktree-create-retry-policy'
import {
  failedWorktreeCreationNeedsRetirement,
  getRetiredNameRegistryForRepo,
  retireGeneratedWorktreeName
} from '../../workspaces/removal/retirement/worktree-name-retirement'
import { createRetiredNameLookup } from '../../../shared/worktree/naming/retired-name-registry'
import { assertNoPendingWorktreeRemovalConflict } from '../../workspaces/removal/worktree-removal-table'
import { isWorktreePathReserved } from '../../workspaces/creation/reserved-worktree-path'
import {
  exactNameBranchConflict,
  exactNameLateCollision,
  exactNameTakenError
} from '../../workspaces/creation/worktree-create-exact-name'
import {
  openWorktreeCreatePathClaim,
  type WorktreeCreatePathClaim
} from '../../workspaces/creation/worktree-create-in-flight'
import { isWslMoveWorktreeBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost,
  readWorktreeMetaForHost,
  worktreeRowTarget
} from '../../persistence/host-qualified-worktree-meta'

// Removal imports both from here; the notifier lives apart so light callers skip this module.
export { notifyWorktreesChanged }

// Bound network fetches so Windows credential-manager GUI hangs cannot wedge creation (STA-1292).
const CREATE_BASE_FALLBACK_FETCH_TIMEOUT_MS = 60_000
// Deferred materialization also fetches outside the create path and needs the same hang bound.
const DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS = 60_000
// Coalesce spawn/sync materialization so competing remote adds cannot strand duplicates.
const worktreePushTargetMaterializeInflight = new Map<string, Promise<GitPushTarget>>()

function worktreePushTargetMaterializeKey(repoPath: string, remoteName: string): string {
  return `${repoPath}::${remoteName}`
}

type StagedStartupResult = {
  startupTerminal?: CreateWorktreeResult['startupTerminal']
  activationSetup?: CreateWorktreeResult['setup']
  didSpawnSetup: boolean
  warning?: string
}

function appendWorktreeCreateWarning(current: string | undefined, next: string): string {
  return current ? `${current} Also ${next[0]?.toLowerCase() ?? ''}${next.slice(1)}` : next
}

function getSetupRunnerCommandPlatformForLaunch(
  setup: CreateWorktreeResult['setup'],
  fallbackPlatform: 'windows' | 'posix'
): 'windows' | 'posix' {
  return getSetupRunnerCommandPlatformForPath(setup?.runnerScriptPath ?? '', fallbackPlatform)
}

/** Missing parent picks degrade to no nesting; malformed or self-referential keys still fail. */
export function assertAttachableParentWorkspace(
  store: Store,
  parentWorkspace: CreateWorktreeArgs['parentWorkspace'],
  childWorkspaceKey: ReturnType<typeof worktreeWorkspaceKey>
): void {
  if (!parentWorkspace) {
    return
  }
  if (parentWorkspace === childWorkspaceKey) {
    throw new Error('A worktree cannot be attached to itself.')
  }
  const parentScope = parseWorkspaceKey(parentWorkspace)
  if (!parentScope) {
    throw new Error(`Invalid parent workspace: ${parentWorkspace}`)
  }
  if (parentScope.type === 'folder' && !store.getFolderWorkspace(parentScope.folderWorkspaceId)) {
    console.warn(`[worktree-create] parent folder workspace not found: ${parentWorkspace}`)
    return
  }
  if (parentScope.type === 'worktree' && !store.getWorktreeMeta(parentScope.worktreeId)) {
    console.warn(`[worktree-create] parent worktree workspace not found: ${parentWorkspace}`)
  }
}

type CreatedWorktreeLineageRecords = {
  lineage: CreateWorktreeResult['lineage']
  workspaceLineage: CreateWorktreeResult['workspaceLineage']
  crossStoreLineage?: CreateWorktreeResult['crossStoreLineage']
}

const NO_CREATED_WORKTREE_LINEAGE: CreatedWorktreeLineageRecords = {
  lineage: null,
  workspaceLineage: null
}

/** `noteLineage`: the common create resolver's answer for a task id in the note, absent an explicit parent. */
export function recordWorkspaceLineageForCreatedWorktree(
  store: Store,
  args: CreateWorktreeArgs,
  worktree: Worktree,
  createdAt: number,
  noteLineage?: WorktreeLineageResolution
): CreatedWorktreeLineageRecords {
  if (args.crossStoreParent) {
    const { crossStoreLineage, warnings } = recordCreatedWorktreeLineage(
      store,
      worktree,
      crossStoreManualLineage(args.crossStoreParent)
    )
    for (const warning of warnings) {
      console.warn(`[worktree-create] ${warning.message}`)
    }
    return { ...NO_CREATED_WORKTREE_LINEAGE, crossStoreLineage: crossStoreLineage ?? null }
  }
  if (!args.parentWorkspace && noteLineage) {
    const { lineage, workspaceLineage, warnings } = recordCreatedWorktreeLineage(
      store,
      worktree,
      noteLineage
    )
    for (const warning of warnings) {
      console.warn(`[worktree-create] ${warning.message}`)
    }
    return { lineage, workspaceLineage }
  }
  if (!args.parentWorkspace || !worktree.instanceId) {
    return NO_CREATED_WORKTREE_LINEAGE
  }
  const childWorkspaceKey = worktreeWorkspaceKey(worktree.id)
  if (args.parentWorkspace === childWorkspaceKey) {
    console.warn(`[worktree-create] refusing to attach ${worktree.id} to itself`)
    return NO_CREATED_WORKTREE_LINEAGE
  }
  const parentScope = parseWorkspaceKey(args.parentWorkspace)
  if (!parentScope) {
    console.warn(`[worktree-create] ignoring invalid parent workspace ${args.parentWorkspace}`)
    return NO_CREATED_WORKTREE_LINEAGE
  }
  if (parentScope.type === 'folder' && !store.getFolderWorkspace(parentScope.folderWorkspaceId)) {
    console.warn(`[worktree-create] parent folder workspace disappeared: ${args.parentWorkspace}`)
    return NO_CREATED_WORKTREE_LINEAGE
  }
  const parentWorktreeMeta =
    parentScope.type === 'worktree'
      ? ((worktree.hostId
          ? readWorktreeMetaForHost(store, parentScope.worktreeId, worktree.hostId)
          : undefined) ?? store.getWorktreeMeta(parentScope.worktreeId))
      : null
  if (parentScope.type === 'worktree' && !parentWorktreeMeta) {
    console.warn(`[worktree-create] parent worktree workspace disappeared: ${args.parentWorkspace}`)
    return NO_CREATED_WORKTREE_LINEAGE
  }

  // Folder parents have no WorktreeLineage row; their link is the workspace lineage record.
  let lineage: CreateWorktreeResult['lineage'] = null
  let parentOutsideLineageBoundary = false
  let lineageOwnedByTwin = false
  if (parentScope.type === 'worktree' && parentWorktreeMeta) {
    if (!parentWorktreeMeta.instanceId) {
      console.warn(
        `[worktree-create] parent ${parentScope.worktreeId} has no instance identity; skipping lineage`
      )
    } else if (!sharesWorktreeLineageBoundary(worktree, parentWorktreeMeta)) {
      parentOutsideLineageBoundary = true
      console.warn(
        `[worktree-create] parent ${parentScope.worktreeId} is outside ${worktree.id}'s execution host; skipping lineage`
      )
    } else {
      const target = worktreeRowTarget(store, worktree)
      lineage =
        (target &&
          store.setWorktreeLineage(target, {
            worktreeId: worktree.id,
            worktreeInstanceId: worktree.instanceId,
            parentWorktreeId: parentScope.worktreeId,
            parentWorktreeInstanceId: parentWorktreeMeta.instanceId,
            origin: 'manual',
            capture: { source: 'manual-action', confidence: 'explicit' },
            createdAt
          })) ??
        null
      lineageOwnedByTwin = lineage === null
    }
  }

  // Out-of-boundary parents and twin-owned buckets must not persist cross-host workspace links.
  if (parentOutsideLineageBoundary || lineageOwnedByTwin) {
    return NO_CREATED_WORKTREE_LINEAGE
  }

  const row: WorkspaceLineage = {
    childWorkspaceKey,
    childInstanceId: worktree.instanceId,
    parentWorkspaceKey: args.parentWorkspace,
    parentInstanceId:
      parentScope.type === 'folder'
        ? parentScope.folderWorkspaceId
        : (parentWorktreeMeta?.instanceId ?? null),
    origin: 'manual',
    capture: {
      source: parentScope.type === 'worktree' ? 'manual-action' : 'active-workspace',
      confidence: 'explicit'
    },
    createdAt
  }
  if (parentScope.type === 'folder') {
    // The checkout exists by now, so a same-id twin owning the bucket only warns.
    const target = worktreeRowTarget(store, worktree)
    const workspaceLineage = (target && store.setFolderParentLineage(target, row)) ?? null
    if (!workspaceLineage) {
      console.warn(
        `[worktree-create] ${worktree.id}'s lineage is held by a same-path workspace on another host; skipping lineage`
      )
    }
    return { lineage, workspaceLineage }
  }
  // A recorded worktree link already wrote this row as its workspace projection.
  const workspaceLineage = lineage ? row : store.setWorkspaceLineage(row)
  return { lineage, workspaceLineage }
}

/** Same refusal as the RPC create, before any checkout exists: a well-formed ref from another store. */
async function assertCreatableCrossStoreParent(
  runtime: OrcaRuntimeService,
  parent: NonNullable<CreateWorktreeArgs['crossStoreParent']>
): Promise<void> {
  // IPC args are unchecked.
  if (!CrossStoreParentRefSchema.safeParse(parent).success) {
    throw new Error('The parent on another machine is malformed.')
  }
  await assertParentInAnotherStore(parent, () => runtime.readStoreInstallationId())
}

async function spawnLocalStartupAndSetupTerminals(args: {
  runtime: OrcaRuntimeService
  worktree: Worktree
  startup: CreateWorktreeArgs['startup']
  setup: CreateWorktreeResult['setup']
  defaultTabs: CreateWorktreeResult['defaultTabs']
  createdWithAgent: CreateWorktreeArgs['createdWithAgent']
  /** An automation's create is background work: its terminals never start a stopped WSL distro (E9). */
  automationCreate: boolean
}): Promise<StagedStartupResult> {
  const { runtime, worktree, startup, defaultTabs, createdWithAgent } = args
  const userAct = args.automationCreate ? {} : { wslUserAct: true as const }
  let { setup } = args
  if (!startup || defaultTabs?.tabs.length) {
    return { didSpawnSetup: false }
  }

  let warning: string | undefined
  let startupTerminalHandle: string | null = null
  let startupTerminal: CreateWorktreeResult['startupTerminal']

  let sequencedStartup = startup
  let wrappedSetupCommandStr: string | undefined
  if (startup && setup?.waitForAgentStartup === true) {
    const platform = getSetupRunnerCommandPlatformForLaunch(
      setup,
      process.platform === 'win32' ? 'windows' : 'posix'
    )
    const sequenced = createSequencedSetupAgentCommands({
      runnerScriptPath: setup.runnerScriptPath,
      startupCommand: startup.command,
      platform,
      shell: setup.shell
    })
    sequencedStartup = {
      ...startup,
      command: sequenced.startupCommand,
      ...(sequenced.startupEnv ? { env: { ...startup.env, ...sequenced.startupEnv } } : {})
    }
    wrappedSetupCommandStr = sequenced.setupCommand
    setup = { ...setup, envVars: { ...setup.envVars, ...sequenced.setupEnv } }
  }

  try {
    // Git add and metadata registration must finish before runtime PTYs can safely resolve this workspace.
    const terminal = await runtime.createTerminal(
      `id:${worktree.id}`,
      {
        command: sequencedStartup.command,
        ...(setup ? { claudeAgentTeamsSourceCommand: startup.command } : {}),
        env: sequencedStartup.env,
        ...(sequencedStartup.launchConfig ? { launchConfig: sequencedStartup.launchConfig } : {}),
        ...(isTuiAgent(createdWithAgent) ? { launchAgent: createdWithAgent } : {}),
        ...(sequencedStartup.viewMode ? { viewMode: sequencedStartup.viewMode } : {}),
        startupCommandDelivery: sequencedStartup.startupCommandDelivery,
        telemetry: sequencedStartup.telemetry,
        // Submitting renderer owns activation; background completion must not yank users who moved on (#9944).
        surfaceOwner: false,
        ...userAct
      },
      worktree
    )
    startupTerminalHandle = terminal.handle
    startupTerminal = {
      spawned: true,
      surface: terminal.surface
    }
  } catch (error) {
    const message = readableWslDistroHoldText(
      error instanceof Error ? error.message : String(error)
    )
    warning = `Failed to create the startup terminal for ${worktree.path}: ${message}`
    console.warn(`[worktree-create] ${warning}`)
    return { didSpawnSetup: false, warning }
  }

  let didSpawnSetup = false
  if (setup) {
    try {
      const setupCommand =
        wrappedSetupCommandStr ??
        buildSetupRunnerCommand(
          setup.runnerScriptPath,
          getSetupRunnerCommandPlatformForLaunch(
            setup,
            process.platform === 'win32' ? 'windows' : 'posix'
          ),
          setup.shell
        )
      await runtime.createTerminal(
        `id:${worktree.id}`,
        {
          title: runtime.getSetupTerminalTitle(),
          command: setupCommand,
          env: setup.envVars,
          activate: false,
          surfaceOwner: false,
          ...userAct
        },
        worktree
      )
      didSpawnSetup = true
    } catch (error) {
      const message = readableWslDistroHoldText(
        error instanceof Error ? error.message : String(error)
      )
      const nextWarning = `failed to create the setup terminal for ${worktree.path}: ${message}`
      warning = appendWorktreeCreateWarning(warning, nextWarning)
      console.warn(`[worktree-create] ${warning}`)
    }
  }

  return {
    ...(setup && !didSpawnSetup
      ? {
          activationSetup: {
            ...setup,
            ...(startupTerminalHandle && wrappedSetupCommandStr
              ? { command: wrappedSetupCommandStr }
              : {})
          }
        }
      : {}),
    ...(startupTerminal ? { startupTerminal } : {}),
    didSpawnSetup,
    ...(warning ? { warning } : {})
  }
}

async function resolveCreateBranchName(
  repoPath: string,
  branchNameOverride: string | undefined,
  sanitizedName: string,
  settings: BranchPrefixSettings,
  username: string | null,
  gitOptions: { wslDistro?: string } = {}
): Promise<string> {
  if (!branchNameOverride) {
    return computeValidatedBranchName(sanitizedName, settings, username)
  }
  if (branchNameOverride.startsWith('-')) {
    throw new Error('Branch name must not start with "-"')
  }
  await gitExecFileAsync(['check-ref-format', '--branch', branchNameOverride], {
    cwd: repoPath,
    ...gitOptions
  })
  return branchNameOverride
}

type SelectedReviewBranchInput = Pick<
  CreateWorktreeArgs,
  | 'branchNameOverride'
  | 'linkedPR'
  | 'linkedGitLabMR'
  | 'linkedBitbucketPR'
  | 'linkedAzureDevOpsPR'
  | 'linkedGiteaPR'
  | 'pushTarget'
>

type SelectedReviewBranch = {
  provider: ForgeProviderId
  number: number
}

function getSelectedReviewBranch(args: SelectedReviewBranchInput): SelectedReviewBranch | null {
  if (typeof args.linkedPR === 'number') {
    return { provider: 'github', number: args.linkedPR }
  }
  if (typeof args.linkedGitLabMR === 'number') {
    return { provider: 'gitlab', number: args.linkedGitLabMR }
  }
  if (typeof args.linkedBitbucketPR === 'number') {
    return { provider: 'bitbucket', number: args.linkedBitbucketPR }
  }
  if (typeof args.linkedAzureDevOpsPR === 'number') {
    return { provider: 'azure-devops', number: args.linkedAzureDevOpsPR }
  }
  if (typeof args.linkedGiteaPR === 'number') {
    return { provider: 'gitea', number: args.linkedGiteaPR }
  }
  return null
}

function isSelectedGitHubPrBranchOverride(
  args: SelectedReviewBranchInput,
  branchName: string
): boolean {
  return typeof args.linkedPR === 'number' && args.branchNameOverride === branchName
}

function isSelectedReviewBranchOverride(
  args: SelectedReviewBranchInput,
  branchName: string
): boolean {
  return getSelectedReviewBranch(args) !== null && args.branchNameOverride === branchName
}

function isMatchingSelectedGitHubPr(
  existingPR: Awaited<ReturnType<typeof getLocalGitHubPrForBranch>>,
  args: SelectedReviewBranchInput,
  branchName: string
): boolean {
  return Boolean(
    existingPR &&
    isSelectedGitHubPrBranchOverride(args, branchName) &&
    existingPR.number === args.linkedPR
  )
}

function isAllowedPushTargetRemoteConflict(
  conflictKind: 'local' | 'remote' | null,
  branchName: string,
  args: SelectedReviewBranchInput
): boolean {
  return (
    conflictKind === 'remote' &&
    isSelectedReviewBranchOverride(args, branchName) &&
    args.pushTarget?.branchName === branchName
  )
}

function getSelectedReviewLookupHints(args: SelectedReviewBranchInput): {
  linkedGitHubPR?: number | null
  linkedGitLabMR?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
} {
  return {
    linkedGitHubPR: args.linkedPR ?? null,
    linkedGitLabMR: args.linkedGitLabMR ?? null,
    linkedBitbucketPR: args.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: args.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: args.linkedGiteaPR ?? null
  }
}

async function getSelectedHostedReviewForBranch(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>,
  branchName: string,
  args: SelectedReviewBranchInput
): Promise<{ matchesSelected: boolean; number: number } | null> {
  const selectedReview = getSelectedReviewBranch(args)
  if (!selectedReview) {
    return null
  }
  const { getHostedReviewForBranch } = await import('../../source-control/hosted-review')
  const review = await getHostedReviewForBranch({
    repoPath: repo.path,
    executionHostId: getStoredRepoExecutionHostId(repo),
    branch: branchName,
    ...getSelectedReviewLookupHints(args)
  })
  if (!review) {
    return null
  }
  return {
    matchesSelected:
      review.provider === selectedReview.provider && review.number === selectedReview.number,
    number: review.number
  }
}

export async function prepareWorktreePushTarget(
  repoPath: string,
  target: GitPushTarget,
  store?: WorktreePushTargetStore | null,
  repoId?: string,
  gitOptions: { wslDistro?: string } = {},
  // Ownership evidence comes only from the host this git runs on.
  hostId?: ExecutionHostId
): Promise<GitPushTarget> {
  await validateGitPushTarget(repoPath, target, gitOptions)
  const prepared = await prepareWorktreePushTargetWithExec(
    // Bound only network fetch; local remote/config probes retain normal untimed behavior.
    (args, cwd) =>
      gitExecFileAsync(args, {
        cwd,
        ...gitOptions,
        ...(args[0] === 'fetch' ? { timeout: DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS } : {})
      }),
    repoPath,
    target,
    (existingRemote) =>
      store
        ? isPushTargetRemoteCreatedByKnownWorktree(
            store,
            { ...target, remoteName: existingRemote },
            repoId,
            hostId
          )
        : false,
    (host) => isGitHubHostAuthenticated(host, repoPath, null, gitOptions)
  )
  // Narrow legacy fork remotes opportunistically without adding migration latency to creation.
  if (store && repoId) {
    void migrateForkRemoteRefspecs(repoPath, repoId, store, gitOptions)
  }
  return prepared
}

/** Carry the proven Git execution host; worktree ID alone cannot distinguish host twins. */
export function ipcGitWorktreeTarget(args: {
  worktreeId?: string
  connectionId?: string
}): HostWorktreeTarget | undefined {
  return args.worktreeId
    ? hostWorktreeTarget({
        id: args.worktreeId,
        hostId: getConnectionExecutionHostId(args.connectionId)
      })
    : undefined
}

export async function materializeWorktreePushTargetRemote(
  repoPath: string,
  target: GitPushTarget,
  store?: WorktreePushTargetStore | null,
  repoId?: string,
  gitOptions: { wslDistro?: string } = {},
  worktree?: HostWorktreeTarget
): Promise<GitPushTarget> {
  if (!target.remoteUrl || target.remoteCreated) {
    return target
  }
  const execGit: GitRemoteExec = (args, cwd) => gitExecFileAsync(args, { cwd, ...gitOptions })
  if (await remoteAlreadyMatchesUrl(execGit, repoPath, target.remoteName, target.remoteUrl)) {
    return runForkRemoteAdoption(repoPath, target, () =>
      adoptExistingForkRemoteForBranch(
        execGit,
        repoPath,
        target,
        gitOptions,
        store,
        repoId,
        worktree
      )
    )
  }
  const key = worktreePushTargetMaterializeKey(repoPath, target.remoteName)
  const existing = worktreePushTargetMaterializeInflight.get(key)
  if (existing) {
    // Join the remote mint, then adopt this caller's branch; failed mints roll back, so propagate rather than writing ghost config.
    await existing
    return runForkRemoteAdoption(repoPath, target, () =>
      adoptExistingForkRemoteForBranch(
        execGit,
        repoPath,
        target,
        gitOptions,
        store,
        repoId,
        worktree
      )
    )
  }
  const promise = prepareWorktreePushTarget(
    repoPath,
    target,
    store,
    repoId,
    gitOptions,
    worktree?.hostId
  )
    .then((prepared) => restoreUpstreamAfterMaterialize(execGit, repoPath, prepared))
    .then((prepared) => {
      persistMaterializedPushTargetIfChanged(store, worktree, prepared, target.remoteName)
      return prepared
    })
    .finally(() => {
      if (worktreePushTargetMaterializeInflight.get(key) === promise) {
        worktreePushTargetMaterializeInflight.delete(key)
      }
    })
  worktreePushTargetMaterializeInflight.set(key, promise)
  return promise
}

// Remote reuse still needs this branch's refspec, tracking ref and upstream, including after the initial materialization.
async function adoptExistingForkRemoteForBranch(
  execGit: GitRemoteExec,
  repoPath: string,
  target: GitPushTarget,
  gitOptions: { wslDistro?: string },
  store: WorktreePushTargetStore | null | undefined,
  repoId: string | undefined,
  worktree: HostWorktreeTarget | undefined
): Promise<GitPushTarget> {
  await ensureRemoteTracksBranchNarrowly(execGit, repoPath, target.remoteName, target.branchName)
  // Config widening imports no refs; fetch missing tracking refs before upstream assignment while repeat calls stay local.
  if (
    !(await forkRemoteTrackingRefExists(execGit, repoPath, target.remoteName, target.branchName))
  ) {
    // Bound this network fetch like the full-mint path.
    await gitExecFileAsync(
      [
        'fetch',
        target.remoteName,
        buildNarrowForkFetchRefspec(target.remoteName, target.branchName)
      ],
      { cwd: repoPath, ...gitOptions, timeout: DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS }
    )
  }
  const restored = await restoreUpstreamAfterMaterialize(execGit, repoPath, target)
  // Persist inherited Orca ownership for orphan cleanup; derive repo ID because IPC and runtime callers supply different context.
  const ownerRepoId = repoId ?? (worktree ? getRepoIdFromWorktreeId(worktree.id) : undefined)
  const owned =
    store !== undefined &&
    ownerRepoId !== undefined &&
    // SAFETY: Legacy null keeps this branch's original failure rather than introducing a fallback.
    isPushTargetRemoteCreatedByKnownWorktree(store!, restored, ownerRepoId, worktree?.hostId)
  const adopted = owned ? { ...restored, remoteCreated: true } : restored
  persistMaterializedPushTargetIfChanged(store, worktree, adopted, target.remoteName)
  return adopted
}

// Serialize per-remote adoption: concurrent git config writes can fail locks or duplicate refspecs.
const forkRemoteAdoptionQueue = new Map<string, Promise<unknown>>()

function runForkRemoteAdoption<T>(
  repoPath: string,
  target: GitPushTarget,
  run: () => Promise<T>
): Promise<T> {
  const key = worktreePushTargetMaterializeKey(repoPath, target.remoteName)
  const previous = forkRemoteAdoptionQueue.get(key)
  const next = previous ? previous.then(run, run) : run()
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  forkRemoteAdoptionQueue.set(key, settled)
  void settled.finally(() => {
    if (forkRemoteAdoptionQueue.get(key) === settled) {
      forkRemoteAdoptionQueue.delete(key)
    }
  })
  return next
}

// Deferred creation bypasses create-time metadata writes; persist ownership or reused remote names for cleanup and status.
function persistMaterializedPushTargetIfChanged(
  store: WorktreePushTargetStore | null | undefined,
  worktree: HostWorktreeTarget | undefined,
  target: GitPushTarget,
  originalRemoteName?: string
): void {
  const remoteRenamed = originalRemoteName !== undefined && target.remoteName !== originalRemoteName
  if ((!target.remoteCreated && !remoteRenamed) || !worktree || !store?.setWorktreeMeta) {
    return
  }
  const repoId = getRepoIdFromWorktreeId(worktree.id)
  const repos = store.getRepos?.()
  // A copy whose repo this host no longer has gets no new row.
  if (
    repos &&
    !repos.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === worktree.hostId)
  ) {
    return
  }
  // Bookkeeping incidental to the push: a project a WSL move is taking skips it, not the push.
  if (isWslMoveWorktreeBlocked(worktree.id, worktree.hostId)) {
    return
  }
  store.setWorktreeMeta(worktree, { pushTarget: target })
}

function isPushTargetRemoteCreatedByKnownWorktree(
  store: WorktreePushTargetStore,
  target: GitPushTarget,
  repoId?: string,
  // A same-id twin's remote on another host proves nothing about this host's remote.
  hostId?: ExecutionHostId
): boolean {
  const rows = hostId ? readAllWorktreeMetaForHost(store, hostId) : store.getAllWorktreeMeta()
  return Object.entries(rows).some(([worktreeId, meta]) => {
    if (repoId && getRepoIdFromWorktreeId(worktreeId) !== repoId) {
      return false
    }
    if (!meta.pushTarget?.remoteCreated) {
      return false
    }
    return referencesPushTargetRemote(meta.pushTarget, target)
  })
}

export async function cleanupUnusedWorktreePushTargetRemote(
  repoPath: string,
  removedWorktreeId: string,
  removed: Pick<WorktreeMeta, 'instanceId' | 'pushTarget'> | undefined,
  store: WorktreePushTargetStore,
  gitOptions: { wslDistro?: string } = {},
  preservedBranchHostId?: ExecutionHostId
): Promise<void> {
  try {
    await cleanupUnusedWorktreePushTargetRemoteWithExec(
      repoPath,
      removedWorktreeId,
      removed,
      store,
      cleanupRemoteExec(gitOptions),
      preservedBranchHostId
    )
  } catch (error) {
    console.warn(`[worktrees] Failed to clean up fork PR remote for ${removedWorktreeId}`, error)
  }
  // Reclaim legacy/external-removal leaks asynchronously; per-repo rate limits bound subprocess cost.
  void reconcileOrphanedPrRemotes(
    repoPath,
    getRepoIdFromWorktreeId(removedWorktreeId),
    store,
    gitOptions,
    preservedBranchHostId
  )
}

export async function configureCreatedWorktreePushTarget(
  worktreePath: string,
  branchName: string,
  target: GitPushTarget,
  gitOptions: { wslDistro?: string; admissionTier?: GitAdmissionTier } = {}
): Promise<GitPushTarget> {
  return configureCreatedWorktreePushTargetWithExec(
    (args, cwd) => gitExecFileAsync(args, { cwd, ...gitOptions }),
    worktreePath,
    branchName,
    target
  )
}

// Report fetching/creating separately; checkout carries Git progress and null marks completion.
export function emitCreateWorktreeProgress(
  mainWindow: BroadcastableWindow | null,
  phase: 'fetching' | 'creating',
  creationId?: string,
  detail?: Pick<CreateWorktreeProgressEvent, 'checkout' | 'worktreeId'>
): void {
  const event: CreateWorktreeProgressEvent = { creationId, phase, ...detail }
  broadcastToFullWindowsOrFallback(mainWindow, 'createWorktree:progress', event)
}

export function createLocalWorktree(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store,
  mainWindow: BroadcastableWindow | null,
  runtime: OrcaRuntimeService,
  timing: WorktreeCreateTimingRecorder = createWorktreeCreateTimingRecorder(),
  onWorkspaceCreated?: (worktreeId: string) => void
): Promise<CreateWorktreeResult> {
  // Always rearm consumed preparation, even if later copy, metadata or startup work fails.
  const rearm: PreparationRearmHolder = { fire: () => {} }
  const pathClaim = openWorktreeCreatePathClaim()
  return worktreeCreateGit
    .run(() =>
      performLocalWorktreeCreate(
        args,
        repo,
        store,
        mainWindow,
        rearm,
        timing,
        runtime,
        pathClaim,
        onWorkspaceCreated
      )
    )
    .finally(() => {
      pathClaim.release()
      // Finish create timing before rearm so replacement preparation is not charged to this request.
      timing.finish()
      rearm.fire()
    })
}

async function performLocalWorktreeCreate(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store,
  mainWindow: BroadcastableWindow | null,
  rearm: PreparationRearmHolder,
  timing: WorktreeCreateTimingRecorder,
  runtime: OrcaRuntimeService,
  pathClaim: WorktreeCreatePathClaim,
  onWorkspaceCreated?: (worktreeId: string) => void
): Promise<CreateWorktreeResult> {
  // Why: no await without a ref, so the common create keeps its synchronous probe start.
  if (args.crossStoreParent !== undefined) {
    await assertCreatableCrossStoreParent(runtime, args.crossStoreParent)
  }
  // A task id in the note names the parent here, as it does for every other create path.
  const noteLineage =
    args.comment && !args.parentWorkspace && !args.crossStoreParent
      ? await runtime
          .resolveLineageForWorktreeCreate({ comment: args.comment }, repo)
          .catch(() => undefined)
      : undefined
  const settings = store.getSettings()
  const worktreePathSettings = getWorktreePathSettings(
    repo,
    settings,
    getWorktreeCreationMirrorDistro(store, repo)
  )
  const localGitExecOptions = getLocalProjectGitExecOptions(store, repo)
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  timing.recordExecutionHost(localWorktreeCreateExecutionHost(localGitExecOptions))
  const hasLocalWorktreeGitOptions = Object.keys(localWorktreeGitOptions).length > 0
  const localWorktreeGitOptionArgs: [] | [{ wslDistro?: string }] = hasLocalWorktreeGitOptions
    ? [localWorktreeGitOptions]
    : []
  const creationId = args.creationId
  const addProjectGitOptions = (options?: AddWorktreeOptions): AddWorktreeOptions => ({
    ...options,
    ...localWorktreeGitOptions,
    ...(creationId
      ? {
          onCheckoutProgress: (checkout: WorktreeCheckoutProgress | null) =>
            emitCreateWorktreeProgress(mainWindow, 'creating', creationId, { checkout })
        }
      : {})
  })

  const requestedName = args.name
  const gitPlatform = getWorktreeNameGitPlatform(repo.path, localWorktreeGitOptions)
  const sanitizedName = sanitizeWorktreeName(args.name, gitPlatform)
  const branchSafeName = sanitizeWorktreeBranchName(args.name, gitPlatform)
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.displayName,
    args.displayNameKind,
    args.name,
    args.cliProvenance?.kind === 'created-by-cli',
    args.nameWasGenerated === true
  )
  const requestedDisplayName = displayNameRequest.value
  // Resolve username only for generated username-prefixed branches; overlap its independent probe with base resolution.
  const usernamePromise =
    !args.branchNameOverride && settings.branchPrefix === 'git-username'
      ? resolveLocalGitUsername(repo.path)
      : Promise.resolve('')
  const anchorMemberPlan = resolveProjectPrimaryMembersForWorktree(store, repo, args)
  // Refused before the fetch and any Git work; only multi-member creates resolve the root this early.
  const taskFolderWorkspaceRoot = anchorMemberPlan?.companions.length
    ? await computeWorkspaceRootAsync(repo.path, worktreePathSettings)
    : undefined
  if (anchorMemberPlan && taskFolderWorkspaceRoot) {
    assertTaskFolderGitMembersShareRootFilesystem(
      anchorMemberPlan,
      () => taskFolderWorkspaceRoot,
      localGitExecOptions.wslDistro
    )
  }
  const { anchorOverrideBase, anchorDefaultBase } = taskFolderAnchorBases(
    anchorMemberPlan?.anchor,
    args.memberBaseBranches
  )
  const resolvedTrackingBaseProbes = new Map<string, RemoteTrackingBase>()
  const baseBranchPromise = resolveWorktreeCreateBase({
    requestedBaseBranch: anchorOverrideBase ?? args.baseBranch,
    repoWorktreeBaseRef: anchorDefaultBase ?? repo.worktreeBaseRef,
    resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit(localGitExecOptions),
    isBaseUsable: async (baseBranchCandidate) => {
      if (runtime) {
        const candidateRemoteBase = await runtime.resolveRemoteTrackingBase(
          repo.path,
          baseBranchCandidate,
          ...localWorktreeGitOptionArgs
        )
        if (candidateRemoteBase) {
          if (
            await runtime.hasRemoteTrackingRef(
              repo.path,
              candidateRemoteBase,
              ...localWorktreeGitOptionArgs
            )
          ) {
            // Only cache positive tracking hits so transient misses never suppress a refresh.
            resolvedTrackingBaseProbes.set(baseBranchCandidate, candidateRemoteBase)
            return true
          }
          return isTrackingCandidateFallbackUsable(
            repo.path,
            baseBranchCandidate,
            candidateRemoteBase.ref,
            localGitExecOptions
          )
        }
      }
      return hasLocalWorktreeBaseRef(repo.path, baseBranchCandidate, localGitExecOptions)
    }
  })
  const [username, resolvedBaseBranch] = await Promise.all([usernamePromise, baseBranchPromise])
  if (!resolvedBaseBranch) {
    throw new Error(
      'Could not resolve a default base ref for this repo. Pick a base branch explicitly and try again.'
    )
  }
  let baseBranch: string = resolvedBaseBranch

  let remoteTrackingBase: RemoteTrackingBase | null = null
  let baseFallback: WorktreeCreateBaseFallback | undefined
  let remoteTrackingRefresh: {
    base: RemoteTrackingBase
    hadLocalBaseRef: boolean
    promise: Promise<RemoteFetchResult>
  } | null = null
  let legacyFetchPromise: Promise<void> | null = null
  let verifiedBase: VerifiedWorktreeBase | undefined

  if (runtime) {
    const reusedTrackingBase = resolvedTrackingBaseProbes.get(baseBranch)
    remoteTrackingBase =
      reusedTrackingBase ??
      (await runtime.resolveRemoteTrackingBase(
        repo.path,
        baseBranch,
        ...localWorktreeGitOptionArgs
      ))
    if (remoteTrackingBase) {
      let hasRemoteTrackingBaseRef =
        reusedTrackingBase !== undefined ||
        (await runtime.hasRemoteTrackingRef(
          repo.path,
          remoteTrackingBase,
          ...localWorktreeGitOptionArgs
        ))
      if (!hasRemoteTrackingBaseRef) {
        // Confirm true absence before switching to a local fallback so a transient object read error never picks a different branch.
        const exactProbe = await probeLocalExactCommitRef(
          repo.path,
          remoteTrackingBase.ref,
          localGitExecOptions
        )
        if (exactProbe.status === 'present') {
          hasRemoteTrackingBaseRef = true
        } else if (exactProbe.status === 'unknown') {
          throw new Error(
            `Could not verify base ref "${baseBranch}". Check your repository and try again.`
          )
        }
      }
      if (hasRemoteTrackingBaseRef) {
        emitCreateWorktreeProgress(mainWindow, 'fetching', args.creationId)
        remoteTrackingRefresh = {
          base: remoteTrackingBase,
          hadLocalBaseRef: true,
          promise: runtime.getOrStartRemoteTrackingBaseRefresh(
            repo.path,
            remoteTrackingBase,
            ...localWorktreeGitOptionArgs
          )
        }
      } else {
        const namedLocalRef = await resolveExactLocalBranchRef(
          repo.path,
          baseBranch,
          localGitExecOptions
        )
        const fallbackLocalRef = !namedLocalRef
          ? await resolveExactLocalBranchRef(
              repo.path,
              remoteTrackingBase.branch,
              localGitExecOptions
            )
          : null
        if (namedLocalRef || fallbackLocalRef) {
          // Offline creation can still use an exact local branch when tracking ref is missing.
          const localDisplayRef = fallbackLocalRef ? remoteTrackingBase.branch : baseBranch
          baseBranch = fallbackLocalRef ?? namedLocalRef!
          baseFallback = {
            requestedRef: remoteTrackingBase.base,
            localRef: localDisplayRef
          }
          remoteTrackingBase = null
        } else {
          emitCreateWorktreeProgress(mainWindow, 'fetching', args.creationId)
          remoteTrackingRefresh = {
            base: remoteTrackingBase,
            hadLocalBaseRef: false,
            promise: runtime.getOrStartRemoteTrackingBaseRefresh(
              repo.path,
              remoteTrackingBase,
              ...localWorktreeGitOptionArgs
            )
          }
        }
      }
    } else {
      const localBase = await probeLocalWorktreeBaseRef(repo.path, baseBranch, localGitExecOptions)
      verifiedBase = localBase.verified
      if (!localBase.usable) {
        emitCreateWorktreeProgress(mainWindow, 'fetching', args.creationId)
        const refreshBase = (base: RemoteTrackingBase): Promise<RemoteFetchResult> =>
          runtime.getOrStartRemoteTrackingBaseRefresh(
            repo.path,
            base,
            ...localWorktreeGitOptionArgs
          )
        const originFetch = runtime
          .fetchRemoteWithCache(repo.path, 'origin', ...localWorktreeGitOptionArgs)
          .then(() => undefined)
          .catch(() => undefined)
        legacyFetchPromise = originFetch
        remoteTrackingBase = await resolveRemoteOnlyBase(
          repo.path,
          baseBranch,
          localGitExecOptions,
          refreshBase,
          () => originFetch
        )
        if (remoteTrackingBase) {
          baseBranch = remoteTrackingBase.base
          remoteTrackingRefresh = {
            base: remoteTrackingBase,
            hadLocalBaseRef: true,
            promise: refreshBase(remoteTrackingBase)
          }
        }
      }
    }
  } else {
    if (!(await hasLocalWorktreeBaseRef(repo.path, baseBranch, localGitExecOptions))) {
      legacyFetchPromise = gitExecFileAsync(['fetch', 'origin'], {
        ...localGitExecOptions,
        timeout: CREATE_BASE_FALLBACK_FETCH_TIMEOUT_MS
      })
        .then(() => undefined)
        .catch(() => undefined)
      emitCreateWorktreeProgress(mainWindow, 'fetching', args.creationId)
    }
  }
  const workspaceRoot =
    taskFolderWorkspaceRoot ?? (await computeWorkspaceRootAsync(repo.path, worktreePathSettings))

  // Hook validation is ref-independent and can overlap required tracking-base refresh.
  const primarySetupScript = (await getEffectiveHooksAsync(repo))?.scripts.setup
  if (primarySetupScript) {
    shouldRunSetupForCreate(repo, args.setupDecision)
  }
  const sparseDirectories = args.sparseCheckout
    ? normalizeSparseDirectories(args.sparseCheckout.directories)
    : []
  if (args.sparseCheckout && sparseDirectories.length === 0) {
    throw new Error('Sparse checkout requires at least one repo-relative directory.')
  }
  const sparsePresetId = attributedSparsePresetId(
    () => store.getSparsePresets(repo.id),
    repo.id,
    args.sparseCheckout?.presetId,
    sparseDirectories
  )

  let effectiveRequestedName = requestedName
  let effectiveSanitizedName = sanitizedName
  let branchName = ''
  let worktreePath = ''

  const branchConflictSubject = args.branchNameOverride ? 'branch name' : 'worktree name'
  let resolved = false
  let checkoutExistingBranch = false
  let selectedExistingLocalBranchName: string | null = null
  let selectedReuseBranchName: string | null = null
  let lastBranchConflictKind: 'local' | 'remote' | null = null
  let lastExistingPR: Awaited<ReturnType<typeof getLocalGitHubPrForBranch>> | null = null
  let lastExistingReviewNumber: number | null = null
  const shouldRetireGeneratedName =
    args.nameWasGenerated === true && isGeneratedWorktreeCreateName(sanitizedName)
  const exactName = args.branchIntent === 'create-exact'
  if (args.nameWasGenerated !== true || args.branchNameOverride) {
    assertNoPendingWorktreeRemovalConflict(repo.path, {
      worktreePath:
        args.nameWasGenerated === true
          ? undefined
          : ensurePathWithinWorkspace(
              computeWorktreePath(sanitizedName, repo.path, worktreePathSettings, workspaceRoot),
              workspaceRoot
            ),
      branch:
        args.branchNameOverride ||
        (await resolveCreateBranchName(
          repo.path,
          undefined,
          branchSafeName,
          settings,
          username,
          localWorktreeGitOptions
        ))
    })
  }
  if (
    args.branchIntent === 'open-existing' &&
    args.branchNameOverride &&
    !args.pushTarget &&
    getSelectedReviewBranch(args) === null
  ) {
    branchName = await resolveCreateBranchName(
      repo.path,
      args.branchNameOverride,
      branchSafeName,
      settings,
      username,
      localWorktreeGitOptions
    )
    let conflict: 'local' | 'remote' | null
    try {
      conflict = await getBranchConflictKind(
        repo.path,
        branchName,
        baseBranch,
        localWorktreeGitOptions
      )
    } catch (error) {
      if (!(error instanceof BranchNamespaceConflictError)) {
        throw error
      }
      conflict = error.conflictKind
    }
    if (conflict === null) {
      selectedReuseBranchName = branchName
    }
  }
  if (args.branchIntent === 'open-existing-v2') {
    if (!args.branchNameOverride || args.pushTarget || getSelectedReviewBranch(args)) {
      throw new Error(
        'Reuse branch requires an explicit branch selection without a review push target.'
      )
    }
    branchName = await resolveCreateBranchName(
      repo.path,
      args.branchNameOverride,
      branchSafeName,
      settings,
      username,
      localWorktreeGitOptions
    )
    checkoutExistingBranch = await canCheckoutExistingLocalBranch(
      repo.path,
      branchName,
      baseBranch,
      localWorktreeGitOptions,
      true
    )
    if (!checkoutExistingBranch) {
      if (remoteTrackingBase?.branch !== branchName) {
        throw new Error(
          `Branch "${branchName}" was not found locally. Select its remote branch again, or turn off Reuse branch.`
        )
      }
      const conflict = await getBranchConflictKind(
        repo.path,
        branchName,
        remoteTrackingBase.ref,
        localWorktreeGitOptions
      )
      if (conflict) {
        throw new WorktreeCreateCollisionError(
          `Cannot reuse branch "${branchName}" because its name conflicts with an existing branch. Choose a different branch or turn off Reuse branch.`
        )
      }
    }
    selectedReuseBranchName = branchName
  }
  const pathIsAvailable = (): boolean => {
    worktreePath = ensurePathWithinWorkspace(
      computeWorktreePath(effectiveSanitizedName, repo.path, worktreePathSettings, workspaceRoot),
      workspaceRoot
    )
    // Pending removals and archived workspaces still own paths Git may already have deleted.
    return (
      !existsSync(worktreePath) &&
      !isWorktreePathReserved(store, repo, worktreePath) &&
      pathClaim.claim(worktreePath)
    )
  }
  const resolveCandidateName = async (): Promise<void> => {
    await timing.time('resolve_name', async () => {
      const retiredNameRegistry = shouldRetireGeneratedName
        ? await getRetiredNameRegistryForRepo(store, repo, store.getRepos(), settings)
        : null
      const isRetiredName = retiredNameRegistry
        ? createRetiredNameLookup(retiredNameRegistry)
        : null
      const maxAttempts =
        shouldRetireGeneratedName || selectedReuseBranchName || args.branchNameOverride
          ? WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
          : WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS * 2
      // Existing review branches need matching branch/path suffixes rather than blocking creation.
      for (let suffix = 1, attempts = 0; attempts < maxAttempts; suffix += 1) {
        if (exactName && suffix > 1) {
          throw exactNameTakenError(requestedName)
        }
        if (attempts === WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS) {
          suffix = await getSuffixAfterHighestTakenBranch(
            repo.path,
            branchName,
            suffix - 1,
            localWorktreeGitOptions
          )
        }
        effectiveSanitizedName = shouldRetireGeneratedName
          ? getGeneratedWorktreeCreateCandidate(
              sanitizedName,
              suffix,
              retiredNameRegistry?.exhaustedTiers
            )
          : getWorktreeCreateCandidate(sanitizedName, suffix)
        effectiveRequestedName = shouldRetireGeneratedName
          ? effectiveSanitizedName
          : requestedName.trim()
            ? getWorktreeCreateCandidate(requestedName, suffix)
            : effectiveSanitizedName
        if (isRetiredName?.(effectiveSanitizedName)) {
          continue
        }
        attempts += 1
        if (selectedReuseBranchName) {
          if (pathIsAvailable()) {
            resolved = true
            break
          }
          continue
        }
        lastExistingReviewNumber = null

        branchName = await resolveCreateBranchName(
          repo.path,
          selectedExistingLocalBranchName
            ? selectedExistingLocalBranchName
            : getBranchNameOverrideCandidate(args.branchNameOverride, suffix),
          shouldRetireGeneratedName
            ? effectiveSanitizedName
            : getWorktreeCreateCandidate(branchSafeName, suffix),
          settings,
          username,
          localWorktreeGitOptions
        )
        const namingBaseBranch = remoteTrackingBase ? remoteTrackingBase.ref : baseBranch
        const tryExistingBranch = async (candidateBranch: string): Promise<boolean> => {
          checkoutExistingBranch = await canCheckoutExistingLocalBranch(
            repo.path,
            candidateBranch,
            namingBaseBranch,
            localWorktreeGitOptions
          )
          return checkoutExistingBranch
        }
        // Explicit branch selections retain the adoption-first path.
        const preferExistingBranch = Boolean(
          args.branchNameOverride || selectedExistingLocalBranchName
        )
        const allowImplicitReuse = args.branchIntent !== 'create-new' && !exactName
        checkoutExistingBranch =
          allowImplicitReuse && preferExistingBranch && (await tryExistingBranch(branchName))
        if (exactName) {
          lastBranchConflictKind = exactNameBranchConflict(
            await getBranchConflictKindStrict(
              repo.path,
              branchName,
              undefined,
              localWorktreeGitOptions
            ),
            branchName
          )
        } else if (checkoutExistingBranch) {
          lastBranchConflictKind = null
        } else {
          const branchResolution = await resolveBranchConflictOrFlatten({
            branchName,
            checkConflict: (candidateBranch) =>
              getBranchConflictKind(
                repo.path,
                candidateBranch,
                allowImplicitReuse ? namingBaseBranch : undefined,
                localWorktreeGitOptions,
                allowImplicitReuse && (!preferExistingBranch || candidateBranch !== branchName)
                  ? () => tryExistingBranch(candidateBranch)
                  : undefined
              )
          })
          branchName = branchResolution.branchName
          lastBranchConflictKind = branchResolution.conflict
        }
        if (checkoutExistingBranch && !selectedExistingLocalBranchName) {
          // Path retries must retain the adopted branch.
          selectedExistingLocalBranchName = branchName
        }
        // A selected review may adopt its remote branch, but exact mode only creates a new one.
        const allowedPushTargetRemoteConflict =
          !exactName &&
          lastBranchConflictKind &&
          isAllowedPushTargetRemoteConflict(lastBranchConflictKind, branchName, args)
        if (lastBranchConflictKind) {
          if (allowedPushTargetRemoteConflict) {
            lastExistingPR = null
            let lookupFailed = false
            const selectedReview = getSelectedReviewBranch(args)
            if (selectedReview?.provider === 'github') {
              try {
                lastExistingPR = await getLocalGitHubPrForBranch(
                  repo.path,
                  branchName,
                  localWorktreeGitOptions,
                  {
                    number: selectedReview.number,
                    request: args,
                    preference: repo.issueSourcePreference
                  }
                )
              } catch {
                lookupFailed = true
              }
              if (!lookupFailed && isMatchingSelectedGitHubPr(lastExistingPR, args, branchName)) {
                lastBranchConflictKind = null
              } else if (lastExistingPR) {
                lastExistingReviewNumber = lastExistingPR.number
              }
            } else if (selectedReview) {
              let hostedReview: Awaited<ReturnType<typeof getSelectedHostedReviewForBranch>> = null
              try {
                hostedReview = await getSelectedHostedReviewForBranch(repo, branchName, args)
              } catch {
                lookupFailed = true
              }
              if (!lookupFailed && hostedReview?.matchesSelected) {
                lastBranchConflictKind = null
              } else if (hostedReview) {
                lastExistingReviewNumber = hostedReview.number
              }
            }
          }
        }
        if (lastBranchConflictKind) {
          continue
        }

        // Probe PR conflicts only after collision (or for an exact name); avoid the common-path gh network round trip.
        if ((suffix > 1 || exactName) && !checkoutExistingBranch) {
          lastExistingPR = null
          try {
            lastExistingPR = await getLocalGitHubPrForBranch(
              repo.path,
              branchName,
              localWorktreeGitOptions
            )
          } catch {
            // GitHub API may be unreachable, rate-limited, or token missing
          }
          if (lastExistingPR && !isMatchingSelectedGitHubPr(lastExistingPR, args, branchName)) {
            lastExistingReviewNumber = lastExistingPR.number
            continue
          }
        }

        if (!pathIsAvailable()) {
          continue
        }

        resolved = true
        break
      }
    })

    if (!resolved) {
      // Snapshot callback-assigned review state for narrowing and report collision exhaustion precisely.
      const existingReviewNumber = lastExistingReviewNumber
      if (existingReviewNumber !== null) {
        throw new WorktreeCreateCollisionError(
          `Branch "${branchName}" already has PR #${String(existingReviewNumber)}. Pick a different ${branchConflictSubject}.`
        )
      }
      if (lastBranchConflictKind) {
        throw new WorktreeCreateCollisionError(
          `Branch "${branchName}" already exists ${lastBranchConflictKind === 'local' ? 'locally' : 'on a remote'}. Pick a different ${branchConflictSubject}.`
        )
      }
      throw new Error(
        `Could not find an available worktree name for "${sanitizedName}". Pick a different worktree name.`
      )
    }
  }
  await resolveCandidateName()

  let staleBaseWarning: string | undefined
  let settledRemoteTrackingRefresh: RemoteFetchResult | null = null
  let remoteTrackingRefreshFellBack = false
  const isExplicitLocalCheckout = args.branchIntent === 'open-existing-v2' && checkoutExistingBranch
  if (remoteTrackingRefresh) {
    await timing.time('refresh_base_ref', async () => {
      const result = await remoteTrackingRefresh.promise
      settledRemoteTrackingRefresh = result
      if (isExplicitLocalCheckout) {
        // Explicit local branch checkouts do not need a tracking base; skip fallback/absence throws.
        return
      }
      if (!result.ok || result.cached) {
        if (!remoteTrackingRefresh.hadLocalBaseRef && !result.ok) {
          throw new Error(
            `Could not refresh base ref "${baseBranch}" from "${remoteTrackingRefresh.base.remote}". Check your network and try again.`
          )
        }
        const trackingRefStillPresent = Boolean(
          await runtime?.hasRemoteTrackingRef(
            repo.path,
            remoteTrackingRefresh.base,
            ...localWorktreeGitOptionArgs
          )
        )
        if (!trackingRefStillPresent) {
          // Confirm true absence before switching bases so a transient object read error never picks a different branch.
          const exactProbe = await probeLocalExactCommitRef(
            repo.path,
            remoteTrackingRefresh.base.ref,
            localGitExecOptions
          )
          if (exactProbe.status === 'absent') {
            if (remoteTrackingRefresh.hadLocalBaseRef) {
              const namedLocalRef = await resolveExactLocalBranchRef(
                repo.path,
                baseBranch,
                localGitExecOptions
              )
              const fallbackLocalRef = !namedLocalRef
                ? await resolveExactLocalBranchRef(
                    repo.path,
                    remoteTrackingRefresh.base.branch,
                    localGitExecOptions
                  )
                : null
              if (namedLocalRef || fallbackLocalRef) {
                const localDisplayRef = fallbackLocalRef
                  ? remoteTrackingRefresh.base.branch
                  : baseBranch
                baseBranch = fallbackLocalRef ?? namedLocalRef!
                baseFallback = {
                  requestedRef: remoteTrackingRefresh.base.base,
                  localRef: localDisplayRef
                }
                remoteTrackingBase = null
                remoteTrackingRefreshFellBack = true
                return
              }
            }
            throw new Error(
              !result.ok
                ? `Could not refresh base ref "${baseBranch}" from "${remoteTrackingRefresh.base.remote}". Check your network and try again.`
                : `Base ref "${baseBranch}" was not found after fetching.`
            )
          }
          if (exactProbe.status === 'unknown' && !remoteTrackingRefresh.hadLocalBaseRef) {
            throw new Error(
              !result.ok
                ? `Could not refresh base ref "${baseBranch}" from "${remoteTrackingRefresh.base.remote}". Check your network and try again.`
                : `Base ref "${baseBranch}" was not found after fetching.`
            )
          }
        }
      }
      if (
        !remoteTrackingRefresh.hadLocalBaseRef &&
        !(result.ok && result.cached) &&
        !(await runtime?.hasRemoteTrackingRef(
          repo.path,
          remoteTrackingRefresh.base,
          ...localWorktreeGitOptionArgs
        ))
      ) {
        throw new Error(`Base ref "${baseBranch}" was not found after fetching.`)
      }
    })
  }
  const finalNamingBase = remoteTrackingBase ? remoteTrackingBase.ref : baseBranch
  if (
    remoteTrackingRefresh &&
    args.branchIntent !== 'open-existing-v2' &&
    checkoutExistingBranch &&
    !(await canCheckoutExistingLocalBranch(
      repo.path,
      branchName,
      finalNamingBase,
      localWorktreeGitOptions
    ))
  ) {
    // Re-run naming against the settled exact base so implicit branch reuse never opens a branch at the wrong commit.
    pathClaim.release()
    resolved = false
    checkoutExistingBranch = false
    selectedExistingLocalBranchName = null
    selectedReuseBranchName = null
    await resolveCandidateName()
  }
  if (remoteTrackingRefresh && settledRemoteTrackingRefresh && !remoteTrackingRefreshFellBack) {
    staleBaseWarning = staleRemoteTrackingBaseWarning(
      settledRemoteTrackingRefresh,
      remoteTrackingRefresh.base,
      checkoutExistingBranch
    )
  }

  assertAttachableParentWorkspace(
    store,
    args.parentWorkspace,
    worktreeWorkspaceKey(`${repo.id}::${worktreePath}`)
  )

  if (legacyFetchPromise) {
    await timing.time('refresh_base_ref', async () => {
      await legacyFetchPromise
    })
  }
  const multiMemberPlan = await resolveTaskFolderForCheckout(store, repo, args)
  const taskFolderRootPath = multiMemberPlan ? worktreePath : undefined
  if (multiMemberPlan && taskFolderRootPath) {
    worktreePath = joinPath(taskFolderRootPath, multiMemberPlan.anchor.segment)
  }
  // Why: the catalog watcher can publish the checkout mid-create; the renderer must not seed it a shell yet.
  emitCreateWorktreeProgress(mainWindow, 'creating', args.creationId, {
    worktreeId: composeWorktreeId(repo.id, worktreePath)
  })

  // Defer fork remote creation/fetch until first synchronization; read-only review creation needs neither.
  const preparedPushTarget: GitPushTarget | undefined = args.pushTarget

  const suggestLocalBaseRefUpdate =
    !settings.refreshLocalBaseRefOnWorktreeCreate &&
    !settings.localBaseRefSuggestionDismissed &&
    Boolean(remoteTrackingBase)
  const remoteTrackingBaseOption = remoteTrackingBase ? { remoteTrackingBase } : undefined
  const existingBranchOption = {
    checkoutExistingBranch,
    ...(args.branchIntent === 'open-existing-v2' && !checkoutExistingBranch
      ? { trackRemoteBranch: true }
      : {}),
    ...remoteTrackingBaseOption,
    ...(suggestLocalBaseRefUpdate ? { suggestLocalBaseRefUpdate } : {})
  }
  const preparedWorktreeOptions = addProjectGitOptions(
    suggestLocalBaseRefUpdate
      ? { ...remoteTrackingBaseOption, suggestLocalBaseRefUpdate }
      : remoteTrackingBaseOption
  )
  const newBranchOptions: AddWorktreeOptions = {
    ...(args.branchIntent === 'open-existing-v2'
      ? addProjectGitOptions(existingBranchOption)
      : preparedWorktreeOptions),
    // pathIsAvailable only picks a path that does not exist and claims it.
    pathProvenAbsent: true,
    ...(verifiedBase ? { verifiedBase } : {})
  }
  let addResult: AddWorktreeResult
  try {
    // The mutation's trailing invalidation keeps older detected scans from publishing pre-create catalogs.
    addResult =
      (await runOrcaWorktreeMutation(repo.id, () =>
        timing.time('git_worktree_add', async () => {
          // Exact mode skips prepared checkouts so the final write is a non-forcing `worktree add -b`.
          if (
            !multiMemberPlan &&
            sparseDirectories.length === 0 &&
            !checkoutExistingBranch &&
            args.branchIntent !== 'open-existing-v2' &&
            !exactName
          ) {
            const prepared = await consumePreparedWorktreeCreate({
              repoPath: repo.path,
              workspaceRoot,
              worktreePath,
              branch: branchName,
              baseBranch,
              refreshLocalBaseRef: settings.refreshLocalBaseRefOnWorktreeCreate,
              options: preparedWorktreeOptions,
              timing
            })
            if (prepared.status === 'hit') {
              // Preparation rearm runs reset --hard; defer it so it cannot occupy admission during this create's Git work.
              rearm.fire = prepared.rearm
              return prepared.result
            }
            if (prepared.rearm) {
              rearm.fire = prepared.rearm
            }
          } else {
            timing.recordPreparedCheckout({
              status: 'miss',
              reason: sparseDirectories.length > 0 ? 'sparse_checkout' : 'checkout_existing_branch'
            })
          }
          if (sparseDirectories.length > 0) {
            if (checkoutExistingBranch) {
              return addSparseWorktree(
                repo.path,
                worktreePath,
                branchName,
                sparseDirectories,
                baseBranch,
                settings.refreshLocalBaseRefOnWorktreeCreate,
                addProjectGitOptions(existingBranchOption)
              )
            }
            return addSparseWorktree(
              repo.path,
              worktreePath,
              branchName,
              sparseDirectories,
              baseBranch,
              settings.refreshLocalBaseRefOnWorktreeCreate,
              newBranchOptions
            )
          }

          if (checkoutExistingBranch) {
            return addWorktree(
              repo.path,
              worktreePath,
              branchName,
              baseBranch,
              settings.refreshLocalBaseRefOnWorktreeCreate,
              false,
              addProjectGitOptions(existingBranchOption)
            )
          }
          return addWorktree(
            repo.path,
            worktreePath,
            branchName,
            baseBranch,
            settings.refreshLocalBaseRefOnWorktreeCreate,
            false,
            newBranchOptions
          )
        })
      )) ?? {}
  } catch (error) {
    if (shouldRetireGeneratedName && failedWorktreeCreationNeedsRetirement(error)) {
      await retireGeneratedWorktreeName(store, repo, settings, effectiveSanitizedName)
    }
    throw exactName
      ? await exactNameLateCollision(error, {
          branchName,
          worktreePath,
          pathExists: async (path) => existsSync(path)
        })
      : error
  }
  // Retire the generated name before fallible metadata work can leave a real workspace name reusable.
  if (shouldRetireGeneratedName) {
    await retireGeneratedWorktreeName(store, repo, settings, effectiveSanitizedName)
  }

  // Upstream assignment needs an existing remote; fork remotes materialize later.
  let configuredPushTarget: GitPushTarget | undefined = preparedPushTarget
  if (preparedPushTarget && !preparedPushTarget.remoteUrl) {
    configuredPushTarget = await configureCreatedWorktreePushTarget(
      worktreePath,
      branchName,
      preparedPushTarget,
      localWorktreeGitOptions
    )
  }

  const {
    created,
    worktrees: gitWorktrees,
    listingComplete
  } = await timing.time('list_created_worktree', async () =>
    resolveCreatedWorktree(repo.path, worktreePath, branchName, localWorktreeGitOptions)
  )
  if (listingComplete) {
    timing.recordWorktreeCount(gitWorktrees.length)
  }

  const worktreeId = `${repo.id}::${created.path}`
  if (created.path !== worktreePath) {
    emitCreateWorktreeProgress(mainWindow, 'creating', args.creationId, { worktreeId })
  }
  let materializedTaskFolder: Awaited<
    ReturnType<typeof materializeCompanionMembersForWorktree>
  > | null = null
  if (multiMemberPlan && taskFolderRootPath) {
    try {
      materializedTaskFolder = await materializeCompanionMembersForWorktree({
        plan: multiMemberPlan,
        taskRootPath: taskFolderRootPath,
        anchorCheckoutPath: created.path,
        branchName,
        refreshRemoteBase: settings.refreshLocalBaseRefOnWorktreeCreate,
        memberBaseBranches: args.memberBaseBranches
      })
    } catch (error) {
      // Roll back the anchor worktree so failed companion creation never orphans it on disk.
      await removeWorktree(repo.path, created.path, true, {
        ...localWorktreeGitOptions,
        deleteBranch: !checkoutExistingBranch,
        forceBranchDelete: !checkoutExistingBranch
      }).catch(() => undefined)
      await rmdir(taskFolderRootPath).catch(() => undefined)
      throw error
    }
  }
  const now = Date.now()
  // Review head SHA/ref seeds creation; Source Control comparison uses the review target branch.
  const metadataBaseRef = args.compareBaseRef ?? remoteTrackingBase?.ref ?? baseBranch
  const metaUpdates: Partial<WorktreeMeta> & WorktreeMetaCreateMutation = {
    // Path IDs can be reused after external deletion; rotate instance identity to reject stale lineage.
    instanceId: randomUUID(),
    replaceExisting: true,
    ...(args.comment ? { comment: args.comment } : {}),
    ...(store.getProjectHostSetups
      ? getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
      : {}),
    ...(materializedTaskFolder
      ? {
          taskFolderId: materializedTaskFolder.taskFolderId,
          taskFolderRoot: materializedTaskFolder.taskFolderRoot,
          taskFolderMembers: materializedTaskFolder.members
        }
      : {}),
    // Seed final activity ordering before scroll-to-reveal so later refresh cannot move the row.
    lastActivityAt: now,
    // createdAt protects the new worktree from ambient PTY bumps for CREATE_GRACE_MS.
    createdAt: now,
    orcaCreatedAt: now,
    orcaCreationSource: 'desktop',
    creatorProvenance: { kind: 'host' },
    orcaCreationWorkspaceLayout: getWorktreeCreationLayout(repo, settings),
    ...(args.automationProvenance ? { automationProvenance: args.automationProvenance } : {}),
    ...(args.cliProvenance ? { cliProvenance: args.cliProvenance } : {}),
    baseRef: metadataBaseRef,
    ...(checkoutExistingBranch || args.branchIntent === 'open-existing-v2'
      ? { preserveBranchOnDelete: true }
      : {}),
    ...(configuredPushTarget
      ? { pushTarget: pushTargetWithLocalBranch(configuredPushTarget, branchName) }
      : {}),
    ...resolveWorktreeCreateDisplayNameMeta(
      requestedDisplayName,
      branchName,
      displayNameRequest.kind,
      { requestedName: effectiveRequestedName, sanitizedName: effectiveSanitizedName }
    ),
    ...(sparseDirectories.length > 0
      ? {
          sparseDirectories,
          sparseBaseRef: metadataBaseRef,
          sparsePresetId
        }
      : {}),
    ...(isTuiAgent(args.createdWithAgent) ? { createdWithAgent: args.createdWithAgent } : {}),
    ...(args.pendingFirstAgentMessageRename === true && isTuiAgent(args.createdWithAgent)
      ? { pendingFirstAgentMessageRename: true }
      : {}),
    ...(args.linkedIssue !== undefined ? { linkedIssue: args.linkedIssue } : {}),
    ...(args.linkedPR !== undefined ? { linkedPR: args.linkedPR } : {}),
    ...(args.linkedLinearIssue !== undefined ? { linkedLinearIssue: args.linkedLinearIssue } : {}),
    ...(args.linkedLinearIssueWorkspaceId !== undefined
      ? { linkedLinearIssueWorkspaceId: args.linkedLinearIssueWorkspaceId }
      : {}),
    ...(args.linkedLinearIssueOrganizationUrlKey !== undefined
      ? { linkedLinearIssueOrganizationUrlKey: args.linkedLinearIssueOrganizationUrlKey }
      : {}),
    ...(args.manualOrder !== undefined ? { manualOrder: args.manualOrder } : {}),
    ...(args.linkedGitLabIssue !== undefined ? { linkedGitLabIssue: args.linkedGitLabIssue } : {}),
    ...(args.linkedGitLabMR !== undefined ? { linkedGitLabMR: args.linkedGitLabMR } : {}),
    ...(args.linkedBitbucketPR !== undefined ? { linkedBitbucketPR: args.linkedBitbucketPR } : {}),
    ...(args.linkedAzureDevOpsPR !== undefined
      ? { linkedAzureDevOpsPR: args.linkedAzureDevOpsPR }
      : {}),
    ...(args.linkedGiteaPR !== undefined ? { linkedGiteaPR: args.linkedGiteaPR } : {}),
    ...(args.linkedWorkItem !== undefined ? { linkedWorkItem: args.linkedWorkItem } : {}),
    ...(args.linkedItems !== undefined ? { linkedItems: args.linkedItems } : {}),
    ...(args.linkedTaskSourceContext !== undefined
      ? { linkedTaskSourceContext: args.linkedTaskSourceContext }
      : {}),
    ...(args.workspaceStatus !== undefined ? { workspaceStatus: args.workspaceStatus } : {})
  }
  let worktree: Worktree
  try {
    const persisted = timing.timeSync('persist_metadata', () => {
      const meta = store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), metaUpdates)
      releaseForgottenWorktreePaths(store, repo, created.path, materializedTaskFolder?.members)
      return { worktree: mergeWorktree(repo.id, created, meta) }
    })
    worktree = persisted.worktree
  } catch (error) {
    if (materializedTaskFolder) {
      await removeWorktree(repo.path, created.path, true, {
        ...localWorktreeGitOptions,
        deleteBranch: !checkoutExistingBranch,
        forceBranchDelete: !checkoutExistingBranch
      }).catch(() => undefined)
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: materializedTaskFolder.taskFolderRoot,
        members: materializedTaskFolder.members,
        anchorCheckoutPath: created.path,
        force: true,
        forceBranchDelete: !checkoutExistingBranch,
        deleteBranch: !checkoutExistingBranch
      }).catch(() => undefined)
    }
    throw error
  }
  onWorkspaceCreated?.(worktreeId)
  const {
    lineage: worktreeLineage,
    workspaceLineage,
    crossStoreLineage
  } = recordWorkspaceLineageForCreatedWorktree(store, args, worktree, now, noteLineage)
  const taskFolderExtraRoots = materializedTaskFolder
    ? [
        materializedTaskFolder.taskFolderRoot,
        ...materializedTaskFolder.members.map((member) => member.checkoutPath)
      ]
    : []
  // Reuse complete listing roots for authorization; incomplete recovery must not replace the repo's full root set.
  if (listingComplete) {
    registerWorktreeRootsForRepo(
      store,
      repo,
      [repo.path, ...gitWorktrees.map((worktree) => worktree.path), ...taskFolderExtraRoots],
      localWorktreeGitOptions
    )
  } else {
    // Incomplete recovery authorizes only the created root until a complete listing repopulates the cache.
    registerCreatedWorktreeRoot(store, repo, created.path)
    for (const extraRoot of taskFolderExtraRoots) {
      registerCreatedWorktreeRoot(store, repo, extraRoot)
    }
  }

  // Materialize configured shared paths before setup scripts need them.
  const symlinkPaths = repo.symlinkPaths ?? []
  if (symlinkPaths.length > 0) {
    await timing.time('create_symlinks', async () => {
      await createWorktreeLinkedPaths(repo.path, created.path, symlinkPaths)
    })
  }

  // Repo shared directories supplement user settings so teammates inherit project configuration (#10451).
  const [sharedDirectories, includePaths] = await Promise.all([
    timing.time('resolve_shared_directories', () =>
      resolveWorktreeSharedDirectories(repo.path, localWorktreeGitOptions)
    ),
    timing.time('resolve_worktreeinclude', () =>
      resolveWorktreeIncludePaths(repo.path, localWorktreeGitOptions)
    )
  ])
  if (sharedDirectories.length > 0) {
    await timing.time('create_shared_directories', async () => {
      await createWorktreeSharedPaths(repo.path, created.path, sharedDirectories)
    })
  }

  // Repo .worktreeinclude promises private copies; skip paths already linked by user settings.
  let includeCopyWarning: string | undefined
  if (includePaths.length > 0) {
    await timing.time('copy_worktreeinclude', async () => {
      const skippedIncludePaths = await createWorktreeCopiedPaths(
        repo.path,
        created.path,
        includePaths
      )
      includeCopyWarning = formatWorktreeIncludeCopyWarning(skippedIncludePaths)
      if (includeCopyWarning) {
        console.warn(`[worktree-include] ${includeCopyWarning}`)
      }
    })
  }

  // Created branch hooks are authoritative; benign divergence from primary must not disable setup (#1280).
  let setup: CreateWorktreeResult['setup']
  let defaultTabs: CreateWorktreeResult['defaultTabs']
  const companionSetupWarnings: string[] = []
  let setupTrustMismatch: SetupTrustMismatch | undefined
  let setupApprovalWarning: string | undefined
  await timing.time('prepare_setup', async () => {
    const createdYamlHooks = await loadHooksAsync(worktreePath)
    const createdEffectiveHooks = getEffectiveHooksFromConfig(repo, createdYamlHooks)
    setupTrustMismatch = checkCreatedWorktreeSetupTrust(
      repo,
      createdYamlHooks,
      args.setupDecision,
      args
    )
    const lacksApproval = sharedSetupLacksApproval(
      repo,
      createdYamlHooks,
      args.setupDecision,
      args,
      { trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store), repos: store.getRepos() }
    )
    if (lacksApproval) {
      setupApprovalWarning =
        'orca.yaml setup skipped because it was not approved; approve it in Orca or pass --setup run to run it.'
    }
    // Only the approved content may run; the client re-prompts with the branch's.
    const setupDecision = setupTrustMismatch || lacksApproval ? 'skip' : args.setupDecision
    try {
      const launch = getDefaultTabsLaunch(createdYamlHooks, repo, setupDecision)
      // Approving the branch's commands opens the command tabs later.
      defaultTabs =
        setupTrustMismatch || lacksApproval ? defaultTabsWithoutCommands(launch) : launch
    } catch (error) {
      // Unapproved target-branch tab commands may create tabs but must not execute.
      console.warn(`[hooks] default tab commands skipped for ${worktreePath}:`, error)
      defaultTabs = createdYamlHooks?.defaultTabs
        ? { tabs: createdYamlHooks.defaultTabs, runCommands: false }
        : undefined
    }
    const anchorSetupScript = createdEffectiveHooks?.scripts.setup
    if (setupTrustMismatch || lacksApproval || (!anchorSetupScript && !materializedTaskFolder)) {
      return
    }
    try {
      if (!shouldRunSetupForCreate(repo, setupDecision)) {
        return
      }
    } catch (error) {
      console.warn(`[hooks] setup hook skipped for ${worktreePath}:`, error)
      return
    }
    try {
      const setupShell = await resolveSetupRunnerShellAsync(settings)
      const companionSetup = materializedTaskFolder
        ? await resolveTrustedCompanionSetupSteps({
            anchorRepo: repo,
            anchorCheckoutPath: created.path,
            members: materializedTaskFolder.members,
            setupDecision,
            approvals: args.companionSetupApprovals,
            getCommittedTrust: () => ({
              repos: store.getRepos(),
              trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store)
            })
          })
        : { steps: [] }
      if (companionSetup.unapprovedMembers?.length) {
        companionSetupWarnings.push(
          `Skipped unapproved orca.yaml setup for ${companionSetup.unapprovedMembers.join(', ')}. Review setup in each linked repository before running it.`
        )
      }
      if (companionSetup.skippedByPolicy?.length) {
        companionSetupWarnings.push(
          `Setup is not automatic for ${companionSetup.skippedByPolicy.join(', ')}. Run setup in each linked repository if needed.`
        )
      }
      const setupScript = buildChainedTaskFolderSetupScript({
        anchorRepo: repo,
        anchorScript: anchorSetupScript,
        companionSteps: companionSetup.steps,
        resolveRunner: (script) =>
          resolveSetupScriptRunner(worktreePath, script, localWorktreeGitOptionArgs[0], setupShell)
      })
      if (!setupScript) {
        return
      }
      // Main generates setup scripts without executing them; generation failure leaves the created workspace usable.
      setup = await createSetupRunnerScript(
        repo,
        worktreePath,
        setupScript,
        localWorktreeGitOptionArgs[0],
        setupShell,
        createdYamlHooks?.setupAgentStartupPolicy
      )
    } catch (error) {
      console.error(`[hooks] Failed to prepare setup runner for ${worktreePath}:`, error)
    }
  })

  // Startup resolves the new id before lifecycle notifications invalidate runtime caches.
  runtime?.invalidateWorktreeCatalog?.(repo.id)
  const stagedStartup = await timing.time('spawn_startup_terminal', () =>
    spawnLocalStartupAndSetupTerminals({
      runtime,
      worktree,
      startup: args.startup,
      setup,
      defaultTabs,
      createdWithAgent: args.createdWithAgent,
      automationCreate: Boolean(args.automationProvenance)
    })
  )

  // Automation terminals are host-provisioned, so return none for renderer launch.
  const provisionedByHost = Boolean(args.automationProvenance)
  if (provisionedByHost && (setup || defaultTabs?.tabs.length)) {
    void runtime.provisionManagedWorktreeTerminals(
      {
        worktreeSelector: `id:${worktree.id}`,
        worktreeId: worktree.id,
        worktreePath: worktree.path,
        ...(setup ? { setup } : {}),
        ...(defaultTabs ? { defaultTabs } : {}),
        hasStartupTerminal: false,
        setupCommandPlatform: getSetupRunnerCommandPlatformForLaunch(setup, 'posix'),
        surfaceOwner: false
      },
      worktree
    )
  }

  extendOrcaWorktreeSettle(repo.id)
  notifyLineageRepos(
    (repoId) => {
      notifyWorktreesChanged(mainWindow, repoId)
      // Paired clients otherwise hear of the new checkout only once its held watcher echoes flush.
      runtime.notifyWorktreesChangedForRemoteClients(repoId)
    },
    repo.id,
    worktreeLineage?.parentWorktreeId
  )
  const createWarning = [
    staleBaseWarning,
    materializedTaskFolder?.staleBaseWarning,
    includeCopyWarning,
    ...companionSetupWarnings,
    addResult.upstreamWarning,
    setupApprovalWarning,
    stagedStartup.warning
  ]
    .filter((warning): warning is string => Boolean(warning))
    .reduce<string | undefined>(appendWorktreeCreateWarning, undefined)
  return {
    worktree: {
      ...worktree,
      workspaceLineage,
      ...(worktreeLineage
        ? { lineage: worktreeLineage, parentWorktreeId: worktreeLineage.parentWorktreeId }
        : {})
    },
    ...(worktreeLineage ? { lineage: worktreeLineage } : {}),
    ...(workspaceLineage ? { workspaceLineage } : {}),
    ...(crossStoreLineage ? { crossStoreLineage } : {}),
    ...(provisionedByHost
      ? {}
      : {
          ...(stagedStartup.activationSetup
            ? { setup: stagedStartup.activationSetup }
            : setup && !stagedStartup.didSpawnSetup
              ? { setup }
              : {}),
          ...(defaultTabs ? { defaultTabs } : {})
        }),
    ...(addResult.localBaseRefRefresh
      ? { localBaseRefRefresh: addResult.localBaseRefRefresh }
      : {}),
    ...(addResult.localBaseRefUpdateSuggestion
      ? { localBaseRefUpdateSuggestion: addResult.localBaseRefUpdateSuggestion }
      : {}),
    ...(stagedStartup.startupTerminal ? { startupTerminal: stagedStartup.startupTerminal } : {}),
    ...(baseFallback ? { baseFallback } : {}),
    ...(setupTrustMismatch ? { setupTrustMismatch } : {}),
    ...(createWarning ? { warning: createWarning } : {}),
    timing: timing.finish()
  }
}
