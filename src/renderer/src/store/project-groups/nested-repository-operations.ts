import type { RpcResultByMethod } from '../../../../shared/rpc-contract/rpc-result-by-method'
import { initializeNewRootProjectGroupOrder } from './project-group-update-persistence'
import { toast } from 'sonner'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { NestedRepoScanResult } from '../../../../shared/project/groups/project-group-types'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '../../runtime/rpc/targets/runtime-client-target'
import { claimAddedProjects } from '@/lib/spaces/claim-added-projects'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { RepoSlice } from '../repos/repo-state'

export function normalizeNestedRepoScanResult(scan: NestedRepoScanResult): NestedRepoScanResult {
  return {
    ...scan,
    stopped: scan.stopped ?? false,
    maxDepth: scan.maxDepth ?? 3,
    maxRepos: scan.maxRepos ?? 100,
    timeoutMs: scan.timeoutMs ?? null
  }
}

export function createNestedRepositoryActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'scanNestedRepos' | 'cancelNestedRepoScan' | 'importNestedRepos'> {
  return {
    scanNestedRepos: async (path, connectionId, controls) => {
      try {
        // Why: Add Project scans on the host the user picked; there is no row yet.
        const target = runtimeTargetForOwnerEnvironment(controls.runtimeEnvironmentId)
        if (target.kind === 'local') {
          const unsubscribe =
            controls.scanId && controls.onProgress
              ? window.api.projectGroups.onNestedScanProgress(({ scanId, scan }) => {
                  if (scanId === controls.scanId) {
                    controls.onProgress?.(normalizeNestedRepoScanResult(scan))
                  }
                })
              : undefined
          try {
            return normalizeNestedRepoScanResult(
              await window.api.projectGroups.scanNested({
                path,
                connectionId,
                scanId: controls.scanId,
                options: { reportProgress: Boolean(unsubscribe) }
              })
            )
          } finally {
            unsubscribe?.()
          }
        }
        return normalizeNestedRepoScanResult(
          await callRuntimeRpc(
            target,
            'projectGroup.scanNested',
            { path },
            // Why: older runtime servers can't stream or cancel scans; keep a bounded failure path for large folders.
            { timeoutMs: 20_000 }
          )
        )
      } catch (err) {
        console.error('Failed to scan nested repos:', err)
        return null
      }
    },

    cancelNestedRepoScan: async (scanId, options) => {
      try {
        const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
        if (target.kind !== 'local') {
          return false
        }
        return await window.api.projectGroups.cancelNestedScan({ scanId })
      } catch (err) {
        console.error('Failed to cancel nested repo scan:', err)
        return false
      }
    },

    importNestedRepos: async (args) => {
      try {
        const target = runtimeTargetForOwnerEnvironment(args.runtimeEnvironmentId)
        const knownGroupIds = new Set(get().projectGroups.map((group) => group.id))
        const result =
          target.kind === 'local'
            ? await window.api.projectGroups.importNested(args)
            : await callRuntimeRpc<RpcResultByMethod['projectGroup.importNested']>(
                target,
                'projectGroup.importNested',
                {
                  parentPath: args.parentPath,
                  groupName: args.groupName,
                  projectPaths: args.projectPaths,
                  scanId: args.scanId,
                  mode: args.mode
                },
                { timeoutMs: 60_000 }
              )
        if (result.group && !knownGroupIds.has(result.group.id)) {
          result.group = await initializeNewRootProjectGroupOrder(target, result.group, get())
        }
        const catalogOptions = { runtimeEnvironmentId: args.runtimeEnvironmentId }
        await get().fetchProjectGroups(catalogOptions)
        await get().fetchFolderWorkspaces(catalogOptions)
        await (args.runtimeEnvironmentId
          ? get().fetchRuntimeEnvironmentRepos(args.runtimeEnvironmentId)
          : get().fetchRepos(catalogOptions))
        claimAddedProjects(
          get(),
          result.projects.flatMap(({ status, projectId }) =>
            status === 'imported' && projectId ? [projectId] : []
          )
        )
        set({ folderWorkspacePathStatuses: {} })
        return result
      } catch (err) {
        console.error('Failed to import nested repos:', err)
        toast.error(
          translate('auto.store.slices.repos.6d3318e813', 'Failed to import repositories'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    }
  }
}
