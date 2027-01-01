import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import {
  buildNestedRepoScanTelemetry,
  createNestedRepoTelemetryAttemptId,
  type NestedRepoTelemetryRuntimeKind
} from '#shared/telemetry/nested-repo-telemetry'
import type { AddRepoExistingWorkspaceSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { NestedRepoScanResult } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeFetchOptions } from '@/store/slices/worktrees/listing/worktree-fetch-options'
import { createNestedRepoScanId } from './add-repo-dialog-types'
import { worktreeRefreshOptions } from '../host-selection/add-repo-runtime-owner'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  wslHostWindowsDriveRefusalForLinuxPath,
  wslHostWindowsDriveRefusalForPickedPath,
  type WslHostWindowsDriveRefusal
} from '#shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { showAddProjectFailure } from '@/store/repos/wsl-host-ready-for-add'
import { withoutStrayTrailingSpaceOnHost } from '@/runtime/files/reads/runtime-server-directory-browser'
import { typedPathForHostOrRefuse } from '@/runtime/hosts/wsl/typed-wsl-host-path-refusal'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'
import type { AddRepoPathOptions } from '@/store/repos/repo-state'
import { addRepoBusyLabels } from './add-repo-busy-labels'
import { runWithFinally } from '@/lib/run-with-finally'
import type {
  FolderConfirmation,
  FolderHandoff
} from '../host-selection/use-add-repo-hosted-controller'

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
  folderConfirmation,
  addNonGitFolder,
  folderHandoff,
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
  folderConfirmation: FolderConfirmation
  folderHandoff?: FolderHandoff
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
  handleAddServerPath: (kind: 'git' | 'folder', typedPath?: string) => Promise<void>
} {
  const [serverPath, setServerPath] = useState('')
  const [isAddingServerPath, setIsAddingServerPath] = useState(false)
  const serverAddGenRef = useRef(0)

  const resetServerPathFlow = useCallback((): void => {
    serverAddGenRef.current++
    setServerPath('')
    setIsAddingServerPath(false)
  }, [])

  const handleAddServerPath = useCallback(
    async (kind: 'git' | 'folder', input = serverPath): Promise<void> => {
      if (!input.trim()) {
        return
      }
      const hostId = activeRuntimeEnvironmentId
        ? toRuntimeExecutionHostId(activeRuntimeEnvironmentId)
        : null
      const access = getWindowsPathAccess(hostId)
      const typedPath = withoutPastedWindowsPathWrapping(input.trimStart())
      // A WSL host refuses /mnt/<drive> up front, before a slow drvfs scan; the host re-checks by mount.
      // A path pasted from Explorer is checked and mapped as the folder picker does.
      const driveRefusal = access
        ? (wslHostWindowsDriveRefusalForPickedPath(typedPath) ??
          wslHostWindowsDriveRefusalForLinuxPath(typedPath))
        : null
      if (driveRefusal) {
        onWindowsDriveRefusal(driveRefusal)
        return
      }
      const hostPath = typedPathForHostOrRefuse(typedPath, hostId)
      if (hostPath === null) {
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
          const path = await withoutStrayTrailingSpaceOnHost(
            activeRuntimeEnvironmentId,
            hostPath
          ).catch((error: unknown) => {
            if (gen === serverAddGenRef.current) {
              showAddProjectFailure(extractIpcErrorMessage(error, String(error)))
            }
            return null
          })
          if (path === null || gen !== serverAddGenRef.current) {
            return
          }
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
          }
          setAddProjectBusyLabel(
            kind === 'git' ? addRepoBusyLabels.openingProject() : addRepoBusyLabels.openingFolder()
          )
          const options: AddRepoPathOptions = {
            runtimeEnvironmentId: activeRuntimeEnvironmentId,
            onNonGitFolder: folderConfirmation(() => gen === serverAddGenRef.current),
            onWindowsDriveRefusal: (refusal) => {
              if (gen === serverAddGenRef.current) {
                onWindowsDriveRefusal(refusal)
              }
            }
          }
          const repo =
            kind === 'folder'
              ? await addNonGitFolder(path, { ...options, activateFolder: !folderHandoff })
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
            await folderHandoff?.onProjectAdded(repo.id, getRepoExecutionHostId(repo))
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
      folderConfirmation,
      addNonGitFolder,
      folderHandoff,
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
