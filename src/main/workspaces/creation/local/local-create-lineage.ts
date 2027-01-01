import type { Store } from '../../../persistence/loading-store/store'
import type { CreateWorktreeArgs, CreateWorktreeResult } from '#shared/worktree/create-types'
import type { WorkspaceLineage } from '#shared/worktree/lineage-types'
import type { Worktree } from '#shared/worktree/types'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { parseWorkspaceKey, worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { sharesWorktreeLineageBoundary } from '#shared/worktree/lineage/resolved-worktree-lineage'
import { CrossStoreParentRefSchema } from '#shared/rpc-contract/workspaces/cross-store-parent-params'
import { assertParentInAnotherStore } from '../../../runtime/workspaces/lineage/cross-store-parent-store-check'
import {
  crossStoreCreateLineage,
  recordCreatedWorktreeLineage
} from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import type { WorktreeLineageResolution } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-resolution'
import {
  readWorktreeMetaForHost,
  worktreeRowTarget
} from '../../../persistence/host-qualified-worktree-meta'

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
  warnings?: CreateWorktreeResult['warnings']
}

const NO_CREATED_WORKTREE_LINEAGE: CreatedWorktreeLineageRecords = {
  lineage: null,
  workspaceLineage: null
}

function logLineageWarnings(warnings: NonNullable<CreateWorktreeResult['warnings']>): void {
  for (const warning of warnings) {
    console.warn(`[worktree-create] ${warning.message}`)
  }
}

export function desktopParentOrigin(args: CreateWorktreeArgs) {
  return args.crossStoreParentInferredFrom === 'active-workspace' &&
    args.crossStoreParent?.workspaceKey.startsWith('folder:')
    ? { crossStoreParentInferredFrom: 'active-workspace' as const }
    : { parentWorkspaceOrigin: 'manual' as const }
}

/** `noteLineage`: admission's captured parent, including explicit parents in restricted mode. */
export function recordWorkspaceLineageForCreatedWorktree(
  store: Store,
  args: CreateWorktreeArgs,
  worktree: Worktree,
  createdAt: number,
  noteLineage?: WorktreeLineageResolution
): CreatedWorktreeLineageRecords {
  const restricted = store.getSettings?.().workspaceLineagePolicy === 'same-project'
  if (restricted && args.parentWorkspace && !noteLineage) {
    // Policy may change while checkout creation awaits; no earlier admission proves this parent.
    noteLineage = {
      kind: 'none',
      warnings: [
        {
          code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
          message:
            'Workspace kept as a root because parent project admission changed during creation.',
          details: {
            parentWorkspaceKey: args.parentWorkspace,
            explicitParent: args.parentWorkspace.startsWith('worktree:')
          }
        }
      ]
    }
  }
  if (args.crossStoreParent) {
    const { crossStoreLineage, warnings } = recordCreatedWorktreeLineage(
      store,
      worktree,
      noteLineage ??
        crossStoreCreateLineage({
          crossStoreParent: args.crossStoreParent,
          ...desktopParentOrigin(args)
        })
    )
    logLineageWarnings(warnings)
    return {
      ...NO_CREATED_WORKTREE_LINEAGE,
      crossStoreLineage: crossStoreLineage ?? null,
      ...(warnings.length ? { warnings } : {})
    }
  }
  // A policy change during checkout must not replace the admission decision with a fresh lookup.
  if (noteLineage) {
    const { lineage, workspaceLineage, warnings } = recordCreatedWorktreeLineage(
      store,
      worktree,
      noteLineage
    )
    logLineageWarnings(warnings)
    return { lineage, workspaceLineage, ...(warnings.length ? { warnings } : {}) }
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
export async function assertCreatableCrossStoreParent(
  runtime: OrcaRuntimeService,
  parent: NonNullable<CreateWorktreeArgs['crossStoreParent']>
): Promise<void> {
  // IPC args are unchecked.
  if (!CrossStoreParentRefSchema.safeParse(parent).success) {
    throw new Error('The parent on another machine is malformed.')
  }
  await assertParentInAnotherStore(parent, () => runtime.parts.host.readStoreInstallationId())
}
