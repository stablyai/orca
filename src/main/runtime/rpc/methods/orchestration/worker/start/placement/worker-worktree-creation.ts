import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
/** Create PTY worktrees agent-first; structured workers create sessions afterwards without startup agents. Setup/default tabs/lineage stay identical. */

import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { suggestCreatureNameForPaths } from '../../../../../../../../shared/worktree/naming/worktree-name-suggestion'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { resolveUnattendedSetupDecision } from '../../../../../../../workspace-hooks/effective-hook-config'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { WorkspaceKey } from '../../../../../../../../shared/workspace/identity/workspace-scope'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../../../../shared/workspace/identity/workspace-scope'
import type { WorkerEffect, WorkerSetupReceipt } from './worker-placement-topology'
import type { CrossStoreParentRef } from '../../../../../../../../shared/worktree/lineage-types'
import type { WorkspaceBotOwner } from '../../../../../../../../shared/worktree/types'
import { bindWorkerTerminal } from '../../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { refuseUnmatchedWorkerSelector } from '../worker-start-selector-refusal'

/** The repo a new worker worktree is created in, and its parent for `new-child`. */
export type WorkerWorktreeCreationTarget = {
  /** `id:<repoId>` once resolved, so a later rename cannot point creation at another repo. */
  repoSelector: string
  /** Absent when the selector does not resolve here and the start is unnamed; creation then fails as before. */
  repoId?: string
  parentWorktreeId?: string
  /** Set instead of `parentWorktreeId` when the caller is a folder workspace (a bot's home, say). */
  parentFolderWorkspace?: WorkspaceKey
  /** The paired coordinator's own workspace, on its machine. */
  crossStoreParent?: CrossStoreParentRef
  /** Durable bot owner passed by the paired coordinator for this worker's workspace. */
  botOwner?: WorkspaceBotOwner
}

type CreationTargetArgs = {
  runtime: Pick<OrcaRuntimeService, 'showManagedWorktree'> & {
    showRepo(selector: string): Promise<{ id: string }>
  }
  requestedWorktree: string
  repo?: string
  callerWorktreeId: string
  crossStoreParent?: CrossStoreParentRef
  botOwner?: WorkspaceBotOwner
  name?: string
  allowDuplicate?: boolean
}

export async function resolveWorkerWorktreeCreationTarget(
  args: CreationTargetArgs
): Promise<WorkerWorktreeCreationTarget> {
  const target = await resolveCreationRepo(args)
  // showRepo misses with `repo_not_found`; the refusal only converts `selector_not_found`.
  const lookup = () =>
    args.runtime.showRepo(target.repoSelector).then(
      (repo) => repo.id,
      (error: unknown) => {
        throw error instanceof Error && error.message === 'repo_not_found'
          ? new Error('selector_not_found')
          : error
      }
    )
  // A named start checks its name per repo, so it refuses here when the repo does not resolve.
  const repoId =
    args.name && !args.allowDuplicate
      ? await refuseUnmatchedWorkerSelector({ flag: '--repo', value: target.repoSelector }, lookup)
      : await lookup().catch(() => undefined)
  return repoId ? { ...target, repoSelector: `id:${repoId}`, repoId } : target
}

async function resolveCreationRepo(
  args: CreationTargetArgs
): Promise<WorkerWorktreeCreationTarget> {
  const { requestedWorktree, repo, crossStoreParent } = args
  const botOwner = args.botOwner ? { botOwner: { ...args.botOwner, how: 'created' as const } } : {}
  // An explicit repo is all a top-level worktree needs, so callers outside a worktree can use it.
  if (requestedWorktree === 'new-top-level' && repo) {
    return { repoSelector: repo, ...botOwner }
  }
  // Its parent is on another machine, so the destination repo here is explicit.
  if (requestedWorktree === 'new-child' && crossStoreParent) {
    if (!repo) {
      throw new OrchestrationError(
        'invalid_argument',
        '--worktree new-child on a paired server needs --repo <selector> naming the repo there.'
      )
    }
    return { repoSelector: repo, crossStoreParent, ...botOwner }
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
  const callerWorktree = await args.runtime
    .showManagedWorktree(`id:${args.callerWorktreeId}`)
    .catch((error: unknown) => {
      if (error instanceof Error && error.message === 'selector_not_found') {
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
  runtime: {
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
    runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER),
    runtime.listRetiredWorktreeNames(repoSelector)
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
  requestedWorktree: string
  target: WorkerWorktreeCreationTarget
  /** Recorded on the new workspace's lineage, so it reads as this worker's. */
  orchestrationContext?: { taskId: string; orchestrationRunId: string }
  params: {
    name?: string
    baseBranch?: string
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
  worktree: Awaited<ReturnType<OrcaRuntimeService['showManagedWorktree']>>
  terminalHandle: string | undefined
  terminalCreation?: RuntimeTerminalCreate
  setupReceipt: WorkerSetupReceipt
}> {
  const { runtime, db, dispatchId, requestedWorktree, target, params, effects } = args
  const setupDecision = resolveUnattendedSetupDecision(
    await runtime.showRepo(target.repoSelector),
    params.setup
  )
  let terminalCreation: RuntimeTerminalCreate | undefined
  db.recordWorkerStage({ dispatchId, stage: 'worktree_creating', effects })
  const created = await runtime.createManagedWorktree({
    onStartupTerminalCreated: (terminal) => {
      terminalCreation = terminal
    },
    repoSelector: target.repoSelector,
    ...(await resolveWorkerWorktreeName(runtime, target.repoSelector, params.name)),
    baseBranch: params.baseBranch,
    displayName: params.displayName,
    ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
    comment: params.comment,
    // setupDecision runs setup without the legacy runHooks activation side effect.
    runHooks: false,
    setupDecision,
    awaitTerminalProvisioning: true,
    observeSetupCompletion: true,
    createdWithAgent: args.agent,
    ...(args.promisedAgentChat ? { promisedAgentChat: true } : {}),
    ...(args.onWorkspaceCreated ? { onWorkspaceCreated: args.onWorkspaceCreated } : {}),
    ...(args.withAgentTerminal
      ? {
          startupAgent: args.agent,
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
  effects.push({
    kind: 'worktree',
    action: requestedWorktree === 'new-child' ? 'created_child' : 'created_top_level',
    id: created.worktree.id,
    name: created.worktree.displayName
  })
  db.recordWorkerStage({
    dispatchId,
    stage: 'worktree_created',
    worktreeId: created.worktree.id,
    effects,
    residualResources: effects
  })
  const setupReceipt = {
    requested: params.setup ?? 'inherit',
    effective: setupDecision,
    source: params.setup ? 'explicit_request' : 'orchestration_default',
    hookFound: created.setupReceipt?.hookFound ?? false,
    startupPolicy: created.setupReceipt?.startupPolicy ?? 'start-immediately',
    state: created.setupReceipt?.state ?? 'not_configured'
  }
  if (args.withAgentTerminal && !terminalHandle) {
    throw new Error(created.warning ?? 'Agent-first worktree creation returned no terminal.')
  }
  const listed = await runtime.listTerminals(`id:${created.worktree.id}`, undefined, {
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
    const paneKey = role === 'agent' ? null : runtime.getTerminalPaneKey(terminal.handle)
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
  const setupTerminal = effects.find(
    (effect) => effect.kind === 'terminal' && effect.role === 'setup'
  )
  effects.push({
    kind: 'setup',
    action: setupDecision,
    requested: setupReceipt.requested,
    effective: setupReceipt.effective,
    source: setupReceipt.source,
    hookFound: setupReceipt.hookFound,
    startupPolicy: setupReceipt.startupPolicy,
    state: setupReceipt.state,
    terminalId: setupTerminalHandle ?? setupTerminal?.id
  })
  return {
    worktree: created.worktree as Awaited<ReturnType<OrcaRuntimeService['showManagedWorktree']>>,
    terminalHandle,
    terminalCreation,
    setupReceipt
  }
}
