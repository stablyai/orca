import { guardedCleanup } from '../../../../workspaces/removal/cleanup-preflight'
import {
  WorktreeArchive,
  WorktreeRestore
} from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  queueWorkspaceArchive,
  queueWorkspaceRestore
} from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import { defineMethod } from '../../core'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'

// Not on the mobile allowlist or in the CLI until archive ships (WORKSPACE_ARCHIVE_SUPPORTED).
export const WORKTREE_ARCHIVE_METHODS = [
  defineMethod({
    name: 'worktree.archive',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeArchive,
    handler: async (params, context) => {
      const { runtime } = context
      const hostId = resolvePairedCallerHostId(
        () => runtime.parts.catalog.listRepos(),
        params.worktree,
        params.hostId
      )
      const conditions = params.preconditions
      return queueWorkspaceArchive(
        runtime,
        params.worktree,
        hostId,
        () => runtime.parts.workspaces.resolveWorktreeRemovalTarget(params.worktree, hostId),
        (target, selectedHost) =>
          conditions
            ? guardedCleanup(
                runtime,
                'worktree.archive',
                `id:${target.id}`,
                conditions,
                (id, beforePtyStop) =>
                  runtime.parts.workspaces.archiveManagedWorktree(`id:${id}`, {
                    hostId: selectedHost,
                    resolvedTarget: target,
                    beforePtyStop
                  }),
                false,
                context,
                target.instanceId ?? target.registered?.instanceId
              )
            : runtime.parts.workspaces.archiveManagedWorktree(`id:${target.id}`, {
                ...(selectedHost ? { hostId: selectedHost } : {}),
                resolvedTarget: target
              }),
        !!conditions
      )
    }
  }),
  defineMethod({
    name: 'worktree.restore',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeRestore,
    handler: async (params, { runtime }) => {
      const hostId = resolvePairedCallerHostId(
        () => runtime.parts.catalog.listRepos(),
        params.worktree,
        params.hostId
      )
      return queueWorkspaceRestore(runtime, params.worktree, hostId, () =>
        runtime.parts.workspaces.restoreArchivedWorktree(params.worktree, {
          ...(hostId ? { hostId } : {}),
          ...(params.setupDecision ? { setupDecision: params.setupDecision } : {})
        })
      )
    }
  })
]
