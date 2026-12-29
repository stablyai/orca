import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
/** Create PTY worktrees agent-first; structured workers create sessions afterwards without startup agents. Setup/default tabs/lineage stay identical. */

import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { suggestCreatureNameForPaths } from '../../../../../../../../shared/worktree/naming/worktree-name-suggestion'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { WorkspaceLookupsPart } from '../../../../../../workspaces/catalog/workspace-lookups-part'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  formatUnattendedSetupSkipWarning,
  readUnattendedSetupTrustContext,
  resolveUnattendedSetupLaunch
} from '../../../../../../../workspace-hooks/effective-hook-config'
import { joinWorkerStartWarnings } from '../launch/worker-launch-preferences'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { wasCreatedWorktreeSetupSkipped } from '../../../../../../../workspace-hooks/created-worktree-setup-trust'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  type WorkspaceKey
} from '../../../../../../../../shared/workspace/identity/workspace-scope'
import type { WorkerEffect, WorkerSetupReceipt } from './worker-placement-topology'
import type { CrossStoreParentRef } from '../../../../../../../../shared/worktree/lineage-types'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import type { WorkspaceBotOwner } from '../../../../../../../../shared/worktree/types'
import { bindWorkerTerminal } from '../../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { repoWorktreeHostScope } from '../../../../../../orchestration/terminal-authority/release/terminal-less-worker-release'
import { isWorkspaceSelectorNotFound } from '../../../../../../workspaces/catalog/workspace-selector-candidates'

/** The repo a new worker worktree is created in, and its parent for `new-child`. */
export type WorkerWorktreeCreationTarget = {
  repoSelector: string
  parentWorktreeId?: string
  /** Set instead of `parentWorktreeId` when the caller is a folder workspace (a bot's home, say). */
  parentFolderWorkspace?: WorkspaceKey
  /** The paired coordinator's own workspace, on its machine. */
  crossStoreParent?: CrossStoreParentRef
  /** Durable bot owner passed by the paired coordinator for this worker's workspace. */
  botOwner?: WorkspaceBotOwner
}

export async function resolveWorkerWorktreeCreationTarget(args: {
  catalog: Pick<WorkspaceLookupsPart, 'showManagedWorktree'>
  requestedWorktree: string
  repo?: string
  callerWorktreeId: string
  crossStoreParent?: CrossStoreParentRef
  botOwner?: WorkspaceBotOwner
}): Promise<WorkerWorktreeCreationTarget> {
  const { requestedWorktree, repo } = args
  const placement = requestedWorktree === 'new-top-level' ? { placement: 'top-level' as const } : {}
  const botOwner = args.botOwner
    ? { botOwner: { ...args.botOwner, how: 'created' as const, ...placement } }
    : {}
  // An explicit repo is all a top-level worktree needs, so callers outside a worktree can use it.
  if (requestedWorktree === 'new-top-level' && repo) {
    return { repoSelector: repo, ...botOwner }
  }
  // Its parent is on another machine, so the destination repo here is explicit.
  if (requestedWorktree === 'new-child' && args.crossStoreParent) {
    if (!repo) {
      throw new OrchestrationError(
        'invalid_argument',
        '--worktree new-child on a paired server needs --repo <selector> naming the repo there.'
      )
    }
    return { repoSelector: repo, crossStoreParent: args.crossStoreParent, ...botOwner }
  }
  const caller = parseWorkspaceKey(args.callerWorktreeId)
  if (caller?.type === 'folder') {
    // A folder has no repo of its own, so it must name the one to create in.
    if (!repo) {
      throw new OrchestrationError(
        'invalid_argument',
        'A worker started from a folder workspace needs --repo to create a worktree.'
      )
    }
    return {
      repoSelector: repo,
      ...(requestedWorktree === 'new-child'
        ? { parentFolderWorkspace: folderWorkspaceKey(caller.folderWorkspaceId) }
        : {})
    }
  }
  const callerWorktree = await args.catalog
    .showManagedWorktree(`id:${args.callerWorktreeId}`)
    .catch((error: unknown) => {
      if (isWorkspaceSelectorNotFound(error)) {
        throw new OrchestrationError(
          'invalid_argument',
          `The dispatching terminal's workspace could not be resolved to a git worktree Orca manages, which --worktree ${requestedWorktree} needs; run from one, or pass --worktree new-top-level --repo <selector>.`
        )
      }
      throw error
    })
  return {
    repoSelector: repo ?? callerWorktree.repoId,
    ...(requestedWorktree === 'new-child' ? { parentWorktreeId: callerWorktree.id } : {})
  }
}

/** No --name gets the creature name a nameless UI create gets, so first-work rename can replace it. */
export async function resolveWorkerWorktreeName(
  catalog: {
    listManagedWorktrees(
      repoSelector: undefined,
      limit: number
    ): Promise<{ worktrees: readonly { path: string }[] }>
    listRetiredWorktreeNames(repoSelector: string): Promise<{
      retiredNamesByRepo: Record<string, readonly string[]>
      retiredNameTiersByRepo: Record<string, number>
    }>
  },
  repoSelector: string,
  name: string | undefined
): Promise<{ name: string; nameWasGenerated?: true }> {
  if (name) {
    return { name }
  }
  // Live names dedupe across projects like the sidebar's; retired names only within this one.
  const [listed, retired] = await Promise.all([
    catalog.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER),
    catalog.listRetiredWorktreeNames(repoSelector)
  ])
  const generated = suggestCreatureNameForPaths(
    listed.worktrees.map((worktree) => worktree.path),
    undefined,
    {
      names: Object.values(retired.retiredNamesByRepo).flat(),
      exhaustedTiers: Math.max(0, ...Object.values(retired.retiredNameTiersByRepo))
    }
  )
  return { name: generated, nameWasGenerated: true }
}

const SESSION_ADDRESS = 'orca_session_id:'

export async function createWorkerWorktree(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  terminalTitle: string
  requestedWorktree: string
  target: WorkerWorktreeCreationTarget
  /** Recorded on the new workspace's lineage, so it reads as this worker's. */
  orchestrationContext?: { taskId: string; orchestrationRunId: string }
  params: {
    name?: string
    baseBranch?: string
    selectedGitMemberIds?: string[]
    memberBaseBranches?: Record<string, string>
    displayName?: string
    comment?: string
    setup?: 'run' | 'skip' | 'inherit'
    from: string
  }
  agent: TuiAgent
  /** Structured creation skips startup agent and TUI trust presets: no PTY menu can consume its first paste. Setup/default tabs still run, matching renderer chat creates. */
  withAgentTerminal: boolean
  promisedAgentChat?: boolean
  onWorkspaceCreated?: (worktreeId: string) => void
  launchPreferences?: AgentLaunchPreferences
  startupPrompt?: string
  onStartupPromptCarry?: (carried: boolean) => void
  effects: WorkerEffect[]
}): Promise<{
  worktree: CreateWorktreeResult['worktree']
  terminalHandle: string | undefined
  terminalCreation?: RuntimeTerminalCreate
  setupReceipt: WorkerSetupReceipt
  warning?: string
}> {
  const { runtime, db, dispatchId, requestedWorktree, target, params, effects } = args
  const repo = await runtime.showRepo(target.repoSelector)
  const setupLaunch = resolveUnattendedSetupLaunch(
    repo,
    params.setup,
    readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
  )
  const action = requestedWorktree === 'new-child' ? 'created_child' : 'created_top_level'
  const creating = { dispatchId, stage: 'worktree_creating' }
  const recordWorktreeLeft = (id: string): void => {
    const residualResources = [{ kind: 'worktree', action, id }]
    db.workerStages.recordWorkerStage({ ...creating, residualResources })
  }
  let terminalCreation: RuntimeTerminalCreate | undefined
  db.workerStages.recordWorkerStage({ ...creating, effects })
  const created = await runtime.parts.workspaceCreation.createManagedWorktree({
    onStartupTerminalCreated: (terminal) => {
      terminalCreation = terminal
      // Persist immediately so a post-spawn provisioning failure never reads as terminal-less.
      db.workerStages.recordWorkerStage({ ...creating, terminalHandle: terminal.handle, effects })
    },
    repoSelector: target.repoSelector,
    ...(await resolveWorkerWorktreeName(runtime.parts.catalog, target.repoSelector, params.name)),
    baseBranch: params.baseBranch,
    selectedGitMemberIds: params.selectedGitMemberIds,
    memberBaseBranches: params.memberBaseBranches,
    displayName: params.displayName,
    ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
    comment: params.comment,
    // setupDecision runs setup without the legacy runHooks activation side effect.
    runHooks: false,
    setupDecision: setupLaunch.decision,
    ...(setupLaunch.approvedSetupHashes?.length
      ? { approvedSetupHashes: setupLaunch.approvedSetupHashes }
      : {}),
    awaitTerminalProvisioning: true,
    observeSetupCompletion: true,
    createdWithAgent: args.agent,
    ...(args.promisedAgentChat ? { promisedAgentChat: true } : {}),
    onUnregisteredCheckoutLeft: recordWorktreeLeft,
    onWorkspaceCreated: (id) => {
      // Setup or a terminal can still fail after this, and the workspace stays.
      recordWorktreeLeft(id)
      args.onWorkspaceCreated?.(id)
    },
    ...(args.withAgentTerminal
      ? {
          startupAgent: args.agent,
          startupTitle: args.terminalTitle,
          startupLaunchSource: 'orchestration',
          startupSuppressUpdatePrompt: true,
          ...(args.startupPrompt ? { startupPrompt: args.startupPrompt } : {}),
          ...(args.onStartupPromptCarry ? { onStartupPromptCarry: args.onStartupPromptCarry } : {}),
          ...(args.launchPreferences ? { startupLaunchPreferences: args.launchPreferences } : {})
        }
      : {}),
    activate: false,
    ...(target.botOwner ? { botOwner: target.botOwner } : {}),
    lineage: target.crossStoreParent
      ? {
          crossStoreParent: target.crossStoreParent,
          crossStoreParentInferredFrom: 'orchestration-context'
        }
      : {
          parentWorktree: target.parentWorktreeId,
          ...(target.parentFolderWorkspace
            ? { parentWorkspace: target.parentFolderWorkspace }
            : {}),
          noParent: requestedWorktree === 'new-top-level',
          callerTerminalHandle: params.from,
          // A chat caller has no terminal; its session places the create among bots.
          ...(params.from.startsWith(SESSION_ADDRESS)
            ? { callerAgentSessionId: params.from.slice(SESSION_ADDRESS.length) }
            : {}),
          orchestrationContext: args.orchestrationContext
        }
  })
  const terminalHandle = created.startupTerminal?.handle
  const { path: rootPath, baseRef: rootBaseRef } = created.worktree
  const [onlyMemberId] = params.selectedGitMemberIds ?? []
  // Member IDs repeat across projects, so the name comes from this workspace's own project.
  const onlyMember = runtime
    .listProjects()
    .find((project) => project.id === created.worktree.projectId)
    ?.members?.find((member) => member.id === onlyMemberId)
  const repositories =
    created.worktree.taskFolderMembers
      ?.filter((member) => member.kind === 'git')
      .map(({ memberId, displayName, checkoutPath, baseRef }) => ({
        id: memberId,
        name: displayName,
        // The root repository's ref is recorded on the worktree itself.
        baseRef: checkoutPath === rootPath ? rootBaseRef : baseRef
      })) ??
    // Choosing only the root makes an ordinary worktree, with no task folder.
    (onlyMemberId
      ? [
          {
            id: onlyMemberId,
            name: onlyMember?.displayName ?? repo.displayName,
            baseRef: rootBaseRef
          }
        ]
      : [])
  effects.push({
    kind: 'worktree',
    action,
    id: created.worktree.id,
    name: created.worktree.displayName,
    createdAt: created.worktree.createdAt ?? Date.now(),
    hostScope: repoWorktreeHostScope(repo),
    baseRef: created.worktree.baseRef,
    ...(repositories.length ? { repositories } : {})
  })
  db.workerStages.recordWorkerStage({
    dispatchId,
    stage: 'worktree_created',
    worktreeId: created.worktree.id,
    ...(terminalHandle ? { terminalHandle } : {}),
    effects,
    residualResources: effects
  })
  const effectiveDecision = wasCreatedWorktreeSetupSkipped(created) ? 'skip' : setupLaunch.decision
  const setupReceipt = {
    requested: params.setup ?? 'inherit',
    effective: effectiveDecision,
    source: params.setup ? 'explicit_request' : 'orchestration_default',
    hookFound: created.setupReceipt?.hookFound ?? false,
    startupPolicy: created.setupReceipt?.startupPolicy ?? 'start-immediately',
    state: created.setupReceipt?.state ?? 'not_configured'
  }
  const warning = joinWorkerStartWarnings(
    created.warning,
    formatUnattendedSetupSkipWarning({
      hookFound: setupReceipt.hookFound,
      state: setupReceipt.state,
      setupTrustMismatch: Boolean(created.setupTrustMismatch),
      skippedUnapprovedSharedHooks: setupLaunch.skippedUnapprovedSharedHooks
    })
  )
  if (args.withAgentTerminal && !terminalHandle) {
    throw new Error(created.warning ?? 'Agent-first worktree creation returned no terminal.')
  }
  const listed = await runtime.parts.queries.listTerminals(`id:${created.worktree.id}`, undefined, {
    includeVisualLayouts: false
  })
  const setupTerminalHandle = created.setupReceipt?.terminalHandle
  for (const terminal of listed.terminals) {
    const role =
      terminal.handle === terminalHandle
        ? 'agent'
        : terminal.handle === setupTerminalHandle
          ? 'setup'
          : 'configured_tab'
    const paneKey =
      role === 'agent' ? null : runtime.parts.records.getTerminalPaneKey(terminal.handle)
    if (role !== 'agent' && paneKey) {
      // They close with the worker; release checks each handle still names this pane.
      bindWorkerTerminal(db, { dispatchId, terminalHandle: terminal.handle, paneKey, role })
    }
    effects.push({
      kind: 'terminal',
      role,
      // Agent-first creation made every listed terminal; reused_agent_terminal incorrectly mixed role with lifecycle.
      action: 'created',
      id: terminal.handle,
      tabId: terminal.tabId,
      leafId: terminal.leafId
    })
  }
  const setupTerminal = effects.find(({ kind, role }) => kind === 'terminal' && role === 'setup')
  effects.push({
    kind: 'setup',
    action: effectiveDecision,
    ...setupReceipt,
    terminalId: setupTerminalHandle ?? setupTerminal?.id
  })
  return {
    worktree: created.worktree,
    terminalHandle,
    terminalCreation,
    setupReceipt,
    ...(warning ? { warning } : {})
  }
}
