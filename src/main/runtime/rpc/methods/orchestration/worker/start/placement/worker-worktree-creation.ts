import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { ExecutionHostId } from '../../../../../../../../shared/execution-host/execution-host'
import { admitWorkspaceWorker } from '../../../../../../workspaces/lifecycle/workspace-worker-lifecycle'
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
import { bindWorkerTerminal } from '../../../../../../orchestration/db/worker-terminal/worker-bound-terminals'

/** The repo a new worker worktree is created in, and its parent for `new-child`. */
export type WorkerWorktreeCreationTarget = {
  repoSelector: string
  parentWorktreeId?: string
  parentHostId?: ExecutionHostId | null
  parentInstanceId?: string
  /** Set instead of `parentWorktreeId` when the caller is a folder workspace (a bot's home, say). */
  parentFolderWorkspace?: WorkspaceKey
  /** The paired coordinator's own workspace, on its machine. */
  crossStoreParent?: CrossStoreParentRef
}

export async function resolveWorkerWorktreeCreationTarget(args: {
  runtime: Pick<OrcaRuntimeService, 'showManagedWorktree'>
  requestedWorktree: string
  repo: string | undefined
  callerWorktreeId: string
  crossStoreParent?: CrossStoreParentRef
}): Promise<WorkerWorktreeCreationTarget> {
  const { requestedWorktree, repo } = args
  // An explicit repo is all a top-level worktree needs, so callers outside a worktree can use it.
  if (requestedWorktree === 'new-top-level' && repo) {
    return { repoSelector: repo }
  }
  // Its parent is on another machine, so the destination repo here is explicit.
  if (requestedWorktree === 'new-child' && args.crossStoreParent) {
    if (!repo) {
      throw new OrchestrationError(
        'invalid_argument',
        '--worktree new-child on a paired server needs --repo <selector> naming the repo there.'
      )
    }
    return { repoSelector: repo, crossStoreParent: args.crossStoreParent }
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
    ...(requestedWorktree === 'new-child'
      ? {
          parentWorktreeId: callerWorktree.id,
          parentHostId: callerWorktree.hostId,
          parentInstanceId: callerWorktree.instanceId
        }
      : {})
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
  /** `--account`: resolved on this host; the created worktree's agent terminal runs on it. */
  claudeAccountId?: string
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
  const parentId = target.parentWorktreeId ?? target.parentFolderWorkspace
  const createArgs: Parameters<OrcaRuntimeService['createManagedWorktree']>[0] = {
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
    onWorkspaceCreated: (worktreeId) => {
      const { changes } = db.withoutWorkerStatusNotice(() =>
        db.db
          .prepare(
            'UPDATE worker_dispatches SET worktree_id = ?, updated_at = ? WHERE dispatch_id = ?'
          )
          .run(worktreeId, new Date().toISOString(), dispatchId)
      )
      if (changes !== 1) {
        throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
      }
      args.onWorkspaceCreated?.(worktreeId)
    },
    ...(args.withAgentTerminal
      ? {
          startupAgent: args.agent,
          startupLaunchSource: 'orchestration',
          startupSuppressUpdatePrompt: true,
          ...(args.startupPrompt ? { startupPrompt: args.startupPrompt } : {}),
          ...(args.onStartupPromptCarry ? { onStartupPromptCarry: args.onStartupPromptCarry } : {}),
          ...(args.launchPreferences ? { startupLaunchPreferences: args.launchPreferences } : {}),
          ...(args.claudeAccountId ? { startupClaudeAccount: args.claudeAccountId } : {})
        }
      : {}),
    activate: false,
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
          orchestrationContext: args.orchestrationContext
        }
  }
  const runCreate = () => {
    if (parentId) {
      runtime.assertWorkerWorkspaceCurrent({
        id: parentId,
        hostId: target.parentHostId,
        instanceId: target.parentInstanceId
      })
    }
    db.recordWorkerStage({ dispatchId, stage: 'worktree_creating', effects })
    return runtime.createManagedWorktree(createArgs)
  }
  const created = parentId
    ? await admitWorkspaceWorker(
        runtime,
        () => ({ id: parentId, hostId: target.parentHostId }),
        runCreate
      )
    : await runCreate()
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
  const terminalHandle = created.startupTerminal?.handle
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
