import { resolveWorkerTaskCandidate } from './runtime-worker-created-lineage'
import { savedInstanceIdReader } from './saved-lineage-reads'
import { getWorkspaceLineagePolicy } from '#shared/workspace-lineage-policy'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import {
  isCrossStoreInferredSource,
  type CrossStoreInferredSource,
  type CrossStoreParentRef,
  type WorktreeLineage,
  type WorkspaceLineage
} from '../../../../shared/worktree/lineage-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

import {
  type WorkspaceKey,
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { sharesResolvedWorktreeLineageBoundary } from '../../../../shared/worktree/lineage/resolved-worktree-lineage'
import { crossStoreParentRefOfRow } from '../../../../shared/worktree/lineage/lineage-row-identity'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type {
  WorkspaceSelectorCandidate,
  WorkspaceSelectorOptions
} from '../catalog/workspace-selector-candidates'
import { readStoreInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { assertParentInAnotherStore } from './cross-store-parent-store-check'
import {
  enforceCreateLineageHostBoundary,
  admitProject,
  validateProjectParent
} from './runtime-project-lineage'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import { RuntimeLineageError, LINEAGE_PARENT_AMBIGUOUS } from './runtime-lineage-error'
import { readHostBotWorkspacePlace } from '../../../bots/workspaces/bot-workspace-place'
import type { BotWorkspacePlace } from '../../../../shared/bots/work/bot-spawned-agent-mute'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  formatAmbiguousCwdParentMessage,
  resolveRuntimeWorktreeCreateLineage,
  type ResolvedWorkspaceParent,
  type WorktreeLineageCandidate,
  type WorktreeLineageInput,
  type WorktreeLineageResolution
} from './runtime-worktree-lineage-resolution'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../catalog/workspace-selector-candidates'

type RuntimeWorktreeLineageDependencies = {
  getStore(): RuntimeStore | null
  getDb(): OrchestrationDb | null
  resolveWorkspace(
    selector: string,
    options?: WorkspaceSelectorOptions
  ): Promise<WorkspaceSelectorCandidate>
  showTerminal(handle: string): Promise<{ worktreeId: string }>
  readBotWorkspacePlace?: (
    workspaceId: string,
    executionHostId: ExecutionHostId
  ) => BotWorkspacePlace
}

function worktreeParent(worktree: ResolvedWorktree): ResolvedWorkspaceParent {
  if (isWorktreeRetiredByRemoval(worktree)) {
    throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
  }
  return {
    type: 'worktree',
    workspaceKey: worktreeWorkspaceKey(worktree.id),
    worktree,
    instanceId: worktree.instanceId ?? null
  }
}

export class RuntimeWorktreeLineageController {
  constructor(private readonly deps: RuntimeWorktreeLineageDependencies) {}

  async resolveCreate(
    input?: WorktreeLineageInput,
    childHostId?: ExecutionHostId,
    childProjectId?: string
  ): Promise<WorktreeLineageResolution> {
    const resolution = await resolveRuntimeWorktreeCreateLineage(input, {
      restrictProjects:
        getWorkspaceLineagePolicy(this.deps.getStore()?.getSettings?.()) === 'same-project',
      resolveParent: (selector) => this.resolveParent(selector),
      // An opted-in explicit parent is classified by its real kind; older requests stay repo-only.
      resolveWorktreeParent: (selector) =>
        input?.matchFolderWorkspaces
          ? this.resolveParent(selector, { matchFolders: true })
          : this.resolveWorktreeParent(selector),
      resolveTaskCandidate: (taskId) => this.resolveTaskCandidate(taskId),
      resolveCaller: async (handle) => {
        const terminal = await this.deps.showTerminal(handle)
        const parent = await this.resolveParent(`id:${terminal.worktreeId}`)
        const db = this.deps.getDb()
        const dispatch = db?.dispatchLookup.getActiveDispatchForTerminal(handle)
        const run = db?.coordinatorRuns.getActiveCoordinatorRun()
        return {
          parent,
          ...(dispatch ? { activeDispatch: { taskId: dispatch.task_id } } : {}),
          ...(run ? { activeRun: { id: run.id, coordinatorHandle: run.coordinator_handle } } : {})
        }
      }
    })
    const retained = enforceCreateLineageHostBoundary(resolution, childHostId)
    if (
      retained.kind === 'lineage' &&
      retained.capture.source === 'cwd-context' &&
      input?.cwdParentAmbiguous === true
    ) {
      throw new RuntimeLineageError(LINEAGE_PARENT_AMBIGUOUS, formatAmbiguousCwdParentMessage())
    }
    const admitted = admitProject(
      this.deps.getStore(),
      retained,
      input,
      childHostId,
      childProjectId
    )
    if (admitted.kind === 'crossStore') {
      await assertParentInAnotherStore(admitted.parent, () => this.readStoreInstallationId())
    }
    const ctx = input?.orchestrationContext
    return ctx?.taskId
      ? {
          ...admitted,
          orchestrationProvenance: {
            taskId: ctx.taskId,
            ...(ctx.orchestrationRunId ? { orchestrationRunId: ctx.orchestrationRunId } : {})
          }
        }
      : admitted
  }

  /** Durable bot ownership of an actor running in `workspaceId`; overridden by `BotWorktreeLineageController`. */
  async resolveActorBotOwner(
    _workspaceId: string,
    _callerAgentSessionId?: string
  ): Promise<WorkspaceBotOwner | undefined> {
    return undefined
  }

  /** The parent a same-store create would infer from this caller context, as a ref for a child in
   * another store. `installationId` is the runtime's published identity, never created here. A
   * reason replaces the ref when none is valid or contexts conflict. */
  async resolveCallerParentForAnotherStore(
    input: Pick<
      WorktreeLineageInput,
      | 'envParentWorkspace'
      | 'callerTerminalHandle'
      | 'callerAgentSessionId'
      | 'cwdParentWorktree'
      | 'cwdParentAmbiguous'
      | 'comment'
    >,
    installationId: string | undefined
  ): Promise<
    | {
        parent: CrossStoreParentRef
        source: CrossStoreInferredSource
        botOwner?: WorkspaceBotOwner
      }
    | { reason: string }
  > {
    let resolution: WorktreeLineageResolution
    try {
      resolution = await this.resolveCreate(input)
    } catch (error) {
      return { reason: errorMessage(error) }
    }
    if (resolution.kind !== 'lineage') {
      const conflict =
        resolution.kind === 'none' &&
        resolution.warnings.some((warning) => warning.code === 'LINEAGE_PARENT_CONTEXT_CONFLICT')
      return {
        reason: conflict
          ? "this terminal's contexts name different workspaces."
          : "Orca couldn't find this terminal's workspace."
      }
    }
    const { parent, capture } = resolution
    const ref = crossStoreParentRefOfRow(
      installationId,
      parent.type === 'folder' ? { id: parent.workspaceKey } : parent.worktree
    )
    if (!ref) {
      return { reason: "Orca couldn't confirm this workspace's identity." }
    }
    if (!isCrossStoreInferredSource(capture.source)) {
      return { reason: "Orca couldn't tell which workspace this command runs in." }
    }
    const parentWorkspaceId = parent.type === 'folder' ? parent.workspaceKey : parent.worktree.id
    const parentHostId =
      parent.type === 'worktree'
        ? (parent.worktree.hostId ?? LOCAL_EXECUTION_HOST_ID)
        : LOCAL_EXECUTION_HOST_ID
    const place = this.deps.readBotWorkspacePlace
      ? this.deps.readBotWorkspacePlace(parentWorkspaceId, parentHostId)
      : readHostBotWorkspacePlace(this.deps.getStore(), parentWorkspaceId, parentHostId)
    const botOwner =
      resolution.botOwner ??
      (await this.resolveActorBotOwner(parentWorkspaceId, input.callerAgentSessionId))
    return {
      parent: place !== null ? { ...ref, botOwned: true } : ref,
      source: capture.source,
      ...(botOwner ? { botOwner } : {})
    }
  }

  /** This store's identity; the published descriptor reads the same file at the canonical path. */
  async readStoreInstallationId(): Promise<string | undefined> {
    return await readStoreInstallationId(null, getCanonicalUserDataPath())
  }

  /** A folder parent needs a unique id, not the child's host; a worktree parent's host is checked later. */
  async resolveParent(
    selector: string,
    options: { matchFolders?: boolean } = {}
  ): Promise<ResolvedWorkspaceParent> {
    const rawSelector = selector.startsWith('id:') ? selector.slice(3) : selector
    const parsed = parseWorkspaceKey(rawSelector)
    const candidate = await this.deps.resolveWorkspace(
      parsed?.type === 'worktree' ? `id:${parsed.worktreeId}` : selector,
      {
        matchFolders: options.matchFolders,
        anyFolderHost: true,
        readOnlyAdmission:
          getWorkspaceLineagePolicy(this.deps.getStore()?.getSettings?.()) === 'same-project'
      }
    )
    return candidate.kind === 'worktree'
      ? worktreeParent(candidate.worktree)
      : {
          type: 'folder',
          workspaceKey: folderWorkspaceKey(candidate.folder.id),
          folderWorkspace: candidate.folder,
          instanceId: null
        }
  }

  /** Repo-backed only, as older requests meant. */
  async resolveWorktreeParent(selector: string): Promise<ResolvedWorkspaceParent> {
    const candidate = await this.deps.resolveWorkspace(selector, {
      readOnlyAdmission:
        getWorkspaceLineagePolicy(this.deps.getStore()?.getSettings?.()) === 'same-project'
    })
    if (candidate.kind !== 'worktree') {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
    return worktreeParent(candidate.worktree)
  }

  validateParent(child: ResolvedWorktree, parent: ResolvedWorktree): void {
    if (child.id === parent.id) {
      throw new RuntimeLineageError('LINEAGE_PARENT_CYCLE', 'A worktree cannot parent itself.')
    }
    if (!sharesResolvedWorktreeLineageBoundary(child, parent)) {
      throw new RuntimeLineageError(
        'LINEAGE_PARENT_CONTEXT_CONFLICT',
        'Parent worktree must be on the same execution host.'
      )
    }
    const store = this.deps.getStore()
    if (validateProjectParent(store, child, parent)) {
      return
    }

    let readSavedInstanceId: ((id: string) => string | undefined) | undefined
    // Reparent invalidates the resolved cache; saved metadata must cover intermediate nodes or longer loops escape detection.
    const instanceIdOf = (id: string): string | undefined => {
      if (id === child.id || id === parent.id) {
        return id === child.id ? child.instanceId : parent.instanceId
      }
      readSavedInstanceId ??= store
        ? savedInstanceIdReader(store, child.hostId ?? parent.hostId)
        : () => undefined
      return readSavedInstanceId(id)
    }
    let cursor: string | undefined = parent.id
    const visited = new Set<string>()
    while (cursor) {
      if (cursor === child.id) {
        throw new RuntimeLineageError(
          'LINEAGE_PARENT_CYCLE',
          'Parent selector would create a lineage cycle.'
        )
      }
      // An unrelated saved loop must not block this parent.
      if (visited.has(cursor)) {
        break
      }
      visited.add(cursor)
      const lineage: WorktreeLineage | undefined = store?.getWorktreeLineage(cursor)
      if (!lineage) {
        break
      }
      if (
        instanceIdOf(cursor) !== lineage.worktreeInstanceId ||
        instanceIdOf(lineage.parentWorktreeId) !== lineage.parentWorktreeInstanceId
      ) {
        break
      }
      cursor = lineage.parentWorktreeId
    }
  }

  async resolveTaskCandidate(taskId: string): Promise<WorktreeLineageCandidate | null> {
    return resolveWorkerTaskCandidate(taskId, this.deps, (id) => this.resolveParent(id))
  }

  async listWorktreeLineage(): Promise<Record<string, WorktreeLineage>> {
    return this.deps.getStore()?.getAllWorktreeLineage() ?? {}
  }

  async listWorkspaceLineage(): Promise<Record<WorkspaceKey, WorkspaceLineage>> {
    return this.deps.getStore()?.getAllWorkspaceLineage() ?? {}
  }
}
