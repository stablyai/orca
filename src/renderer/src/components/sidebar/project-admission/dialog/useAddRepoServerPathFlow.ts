import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import {
  buildNestedRepoScanTelemetry,
  createNestedRepoTelemetryAttemptId,
  type NestedRepoTelemetryRuntimeKind
} from '../../../../../../shared/telemetry/nested-repo-telemetry'
import type { AddRepoExistingWorkspaceSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorktreeFetchOptions } from '@/store/slices/worktrees/listing/worktree-fetch-options'
import { createNestedRepoScanId } from './add-repo-dialog-types'
import { worktreeRefreshOptions } from '../host-selection/add-repo-runtime-owner'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  wslHostWindowsDriveRefusalForLinuxPath,
  type WslHostWindowsDriveRefusal
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import type { AddRepoPathOptions } from '@/store/repos/repo-state'
import { addRepoBusyLabels } from './add-repo-busy-labels'
import { runWithFinally } from '@/lib/run-with-finally'
import { useAppStore } from '@/store/index'
import { enclosingGitRootOfChildFolder } from '../../../../../../shared/project/groups/nested-repo-child-folder'
import { pauseForFolderConfirmation } from './non-git-folder-confirmation'
import { holdPausedAdd, resetKeepingPausedAdd, type PausedAddRef } from './paused-add'

type ShowNestedRepoReview = (args: {
  scan: NestedRepoScanResult
  selectedPath: string
  connectionId: string | null
  attemptId: string
  runtimeKind: NestedRepoTelemetryRuntimeKind
  inProgress: boolean
  scanId: string | null
  runtimeEnvironmentId?: string | null
}) => void

export function useAddRepoServerPathFlow({
  addRepoPath,
  addNonGitFolder,
  activeRuntimeEnvironmentId,
  closeModal,
  fetchWorktrees,
  getNestedRepoRuntimeKind,
  scanNestedRepos,
  setActiveNestedScanId,
  setNestedScanInProgress,
  showNestedRepoReview,
  onGitRepoReady,
  setAddProjectBusyLabel,
  onWindowsDriveRefusal
}: {
  addRepoPath: (
    path: string,
    kind?: 'git' | 'folder',
    options?: AddRepoPathOptions
  ) => Promise<Repo | null>
  addNonGitFolder: (path: string, options?: AddRepoPathOptions) => Promise<Repo | null>
  activeRuntimeEnvironmentId: string | null
  closeModal: () => void
  fetchWorktrees: (repoId: string, options?: WorktreeFetchOptions) => Promise<unknown>
  getNestedRepoRuntimeKind: (connectionId: string | null) => NestedRepoTelemetryRuntimeKind
  scanNestedRepos: (
    path: string,
    connectionId: string | undefined,
    controls: {
      scanId?: string
      onProgress?: (scan: NestedRepoScanResult) => void
      runtimeEnvironmentId: string | null
    }
  ) => Promise<NestedRepoScanResult | null>
  setActiveNestedScanId: (scanId: string | null, runtimeEnvironmentId?: string | null) => void
  setNestedScanInProgress: (inProgress: boolean) => void
  showNestedRepoReview: ShowNestedRepoReview
  onGitRepoReady: (
    repoId: string,
    source: AddRepoExistingWorkspaceSource,
    executionHostId?: ExecutionHostId
  ) => Promise<void>
  setAddProjectBusyLabel: (label: string | null) => void
  /** Shown inline by the dialog, whether this client or the host refused. */
  onWindowsDriveRefusal: (refusal: WslHostWindowsDriveRefusal) => void
}): {
  serverPath: string
  isAddingServerPath: boolean
  setServerPath: Dispatch<SetStateAction<string>>
  resetServerPathFlow: () => void
  handleAddServerPath: (kind: 'git' | 'folder') => Promise<void>
} {
  const [serverPath, setServerPath] = useState('')
  const [isAddingServerPath, setIsAddingServerPath] = useState(false)
  const serverAddGenRef = useRef(0)
  const pausedAddRef: PausedAddRef = useRef(null)

  const resetServerPathFlow = useCallback((): void => {
    resetKeepingPausedAdd(pausedAddRef, serverAddGenRef)
    setServerPath('')
    setIsAddingServerPath(false)
  }, [])

  const handleAddServerPath = useCallback(
    async (kind: 'git' | 'folder'): Promise<void> => {
      const path = serverPath.trim()
      if (!path) {
        return
      }
      // A WSL host refuses /mnt/<drive> up front, before a slow drvfs scan; the host re-checks by mount.
      const driveRefusal =
        activeRuntimeEnvironmentId &&
        getWindowsPathAccess(toRuntimeExecutionHostId(activeRuntimeEnvironmentId))
          ? wslHostWindowsDriveRefusalForLinuxPath(path)
          : null
      if (driveRefusal) {
        onWindowsDriveRefusal(driveRefusal)
        return
      }
      const gen = ++serverAddGenRef.current
      setIsAddingServerPath(true)
      setAddProjectBusyLabel(
        kind === 'git'
          ? addRepoBusyLabels.scanningRepositories()
          : addRepoBusyLabels.openingFolder()
      )
      await runWithFinally(
        async () => {
          if (kind === 'git') {
            const attemptId = createNestedRepoTelemetryAttemptId()
            const runtimeKind = getNestedRepoRuntimeKind(null)
            const supportsStreamingScan = runtimeKind !== 'runtime'
            const scanId = supportsStreamingScan ? createNestedRepoScanId() : null
            if (scanId) {
              setActiveNestedScanId(scanId, activeRuntimeEnvironmentId)
              setNestedScanInProgress(true)
            }
            const scan = await scanNestedRepos(path, undefined, {
              runtimeEnvironmentId: activeRuntimeEnvironmentId,
              ...(scanId
                ? {
                    scanId,
                    onProgress: (progressScan: NestedRepoScanResult) => {
                      if (
                        gen !== serverAddGenRef.current ||
                        progressScan.selectedPathKind !== 'non_git_folder' ||
                        progressScan.repos.length === 0
                      ) {
                        return
                      }
                      showNestedRepoReview({
                        scan: progressScan,
                        selectedPath: path,
                        connectionId: null,
                        attemptId,
                        runtimeKind,
                        inProgress: true,
                        scanId,
                        runtimeEnvironmentId: activeRuntimeEnvironmentId
                      })
                    }
                  }
                : {})
            })
            if (gen !== serverAddGenRef.current) {
              return
            }
            setNestedScanInProgress(false)
            setActiveNestedScanId(null)
            track(
              'add_repo_nested_scan_result',
              buildNestedRepoScanTelemetry({
                attemptId,
                surface: 'sidebar',
                runtimeKind,
                scan
              })
            )
            if (scan?.selectedPathKind === 'non_git_folder' && scan.repos.length > 0) {
              showNestedRepoReview({
                scan,
                selectedPath: path,
                connectionId: null,
                attemptId,
                runtimeKind,
                inProgress: false,
                scanId,
                runtimeEnvironmentId: activeRuntimeEnvironmentId
              })
              return
            }
            const enclosingGitRoot = scan ? enclosingGitRootOfChildFolder(scan) : null
            if (enclosingGitRoot) {
              // Why: Git registration would resolve a child folder to its repository root (#9314).
              closeModal()
              // The confirmation reports its own failure, so nothing here waits on it.
              pauseForFolderConfirmation(useAppStore.getState().openModal, path, scan, {
                runtimeEnvironmentId: activeRuntimeEnvironmentId,
                isCurrentAdd: holdPausedAdd(pausedAddRef, serverAddGenRef, gen),
                completeGitRepoAdd: (repoId, hostId) =>
                  onGitRepoReady(repoId, 'runtime_server_path', hostId)
              })
              return
            }
          }
          setAddProjectBusyLabel(
            kind === 'git' ? addRepoBusyLabels.openingProject() : addRepoBusyLabels.openingFolder()
          )
          const options = {
            runtimeEnvironmentId: activeRuntimeEnvironmentId,
            onWindowsDriveRefusal
          }
          const repo =
            kind === 'folder'
              ? await addNonGitFolder(path, options)
              : await addRepoPath(path, kind, options)
          if (gen !== serverAddGenRef.current) {
            return
          }
          if (repo && isGitRepoKind(repo)) {
            // A persisted repo should still reveal after a transient non-authoritative refresh.
            const ownerOptions = worktreeRefreshOptions(activeRuntimeEnvironmentId ?? null)
            await fetchWorktrees(repo.id, ownerOptions)
            if (gen !== serverAddGenRef.current) {
              return
            }
            await onGitRepoReady(repo.id, 'runtime_server_path', ownerOptions.executionHostId)
          } else if (repo) {
            closeModal()
          }
        },
        () => {
          if (gen === serverAddGenRef.current) {
            setNestedScanInProgress(false)
            setActiveNestedScanId(null)
            setIsAddingServerPath(false)
            setAddProjectBusyLabel(null)
          }
        }
      )
    },
    [
      addRepoPath,
      addNonGitFolder,
      activeRuntimeEnvironmentId,
      closeModal,
      fetchWorktrees,
      getNestedRepoRuntimeKind,
      onGitRepoReady,
      onWindowsDriveRefusal,
      scanNestedRepos,
      serverPath,
      setActiveNestedScanId,
      setAddProjectBusyLabel,
      setNestedScanInProgress,
      showNestedRepoReview
    ]
  )

  return { serverPath, isAddingServerPath, setServerPath, resetServerPathFlow, handleAddServerPath }
}
