import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { toast } from 'sonner'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type {
  NestedRepoCandidate,
  NestedRepoScanResult
} from '#shared/project/groups/project-group-types'
import type { ProjectMember } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { normalizeNestedRepoScanResult } from '@/store/project-groups/nested-repository-operations'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import {
  buildScannedProjectMembers,
  prepareFolderScanCandidates,
  type ProbedMemberMetadata
} from './project-member-folder-scan'

export type PendingFolderMemberScan = {
  scan: NestedRepoScanResult
  candidates: NestedRepoCandidate[]
  alreadyLinkedCount: number
}

const EMPTY_SCAN_PATHS: ReadonlySet<string> = new Set<string>()

export function useProjectMemberFolderScan(args: {
  repo: Repo
  repoHostId: ExecutionHostId
  isLocalHost: boolean
  remoteEnvironmentId: string | null
  repos: readonly Repo[]
  linkedPaths: ReadonlySet<string>
  /** Latest committed membership; the probe awaits must not save over a stale snapshot. */
  readLatestMembership: () => {
    members: readonly ProjectMember[]
    linkedPaths: ReadonlySet<string>
  }
  addMembers: (candidates: ProjectMember[]) => Promise<number | null>
  beginOperation: () => () => void
  setErrorText: (text: string | null) => void
}): {
  scanning: boolean
  pendingScan: PendingFolderMemberScan | null
  selectedScanPaths: ReadonlySet<string>
  setSelectedScanPaths: Dispatch<SetStateAction<Set<string>>>
  closeScanDialog: () => void
  startFolderScan: () => void
  confirmScannedRepositories: () => void
} {
  const {
    repo,
    repoHostId,
    isLocalHost,
    remoteEnvironmentId,
    repos,
    linkedPaths,
    readLatestMembership,
    addMembers,
    beginOperation,
    setErrorText
  } = args
  const t = useTranslate()
  const scopeKey = `${repo.id}\0${repoHostId}`
  const [scanningScopeKey, setScanningScopeKey] = useState<string | null>(null)
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey)
  const [pendingState, setPendingState] = useState<{
    scopeKey: string
    pendingScan: PendingFolderMemberScan
    selectedScanPaths: Set<string>
  } | null>(null)
  const scanRequestGenRef = useRef(0)

  // Why: a scope change must not leave stale scanning state behind.
  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey)
    setScanningScopeKey(null)
  }

  useEffect(() => {
    scanRequestGenRef.current += 1
  }, [scopeKey])

  const activePending = pendingState?.scopeKey === scopeKey ? pendingState : null
  const scanning = scanningScopeKey === scopeKey
  const pendingScan = activePending?.pendingScan ?? null
  const selectedScanPaths = activePending?.selectedScanPaths ?? EMPTY_SCAN_PATHS

  const setSelectedScanPaths: Dispatch<SetStateAction<Set<string>>> = (updater) => {
    setPendingState((previous) => {
      if (!previous || previous.scopeKey !== scopeKey) {
        return previous
      }
      const nextPaths =
        typeof updater === 'function' ? updater(previous.selectedScanPaths) : updater
      return { ...previous, selectedScanPaths: nextPaths }
    })
  }

  const closeScanDialog = (): void => {
    setPendingState(null)
  }

  const startFolderScan = (): void => {
    const requestGen = ++scanRequestGenRef.current
    const requestScopeKey = scopeKey
    setErrorText(null)
    setScanningScopeKey(requestScopeKey)
    const runScan = async (): Promise<NestedRepoScanResult> => {
      if (isLocalHost) {
        return normalizeNestedRepoScanResult(
          await window.api.projectGroups.scanNested({ path: repo.path })
        )
      }
      if (!remoteEnvironmentId) {
        throw new Error('Folder scanning is unavailable for this host.')
      }
      return normalizeNestedRepoScanResult(
        await callRuntimeRpc(
          { kind: 'environment', environmentId: remoteEnvironmentId },
          'projectGroup.scanNested',
          { path: repo.path },
          { timeoutMs: 20_000 }
        )
      )
    }
    void runScan()
      .then((scan) => {
        if (requestGen !== scanRequestGenRef.current) {
          return
        }
        setScanningScopeKey((current) => (current === requestScopeKey ? null : current))
        const prepared = prepareFolderScanCandidates({ scan, linkedPaths })
        if (prepared.candidates.length === 0) {
          if (scan.truncated || scan.timedOut || scan.stopped) {
            toast.warning(
              t(
                'settings.project.members.refreshIncompleteNoneFound',
                'The folder scan stopped early; some repositories may not have been found'
              )
            )
            return
          }
          toast.info(
            t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
          )
          return
        }
        setPendingState({
          scopeKey: requestScopeKey,
          pendingScan: {
            scan,
            candidates: prepared.candidates,
            alreadyLinkedCount: prepared.alreadyLinkedCount
          },
          selectedScanPaths: prepared.defaultSelectedPaths
        })
      })
      .catch((error: unknown) => {
        if (requestGen !== scanRequestGenRef.current) {
          return
        }
        setErrorText(readIpcErrorDetail(error) ?? String(error))
        setScanningScopeKey((current) => (current === requestScopeKey ? null : current))
      })
  }

  const confirmScannedRepositories = (): void => {
    if (!pendingScan) {
      return
    }
    const latestLinkedKeys = new Set(
      [...linkedPaths].map((entry) => normalizeRuntimePathForComparison(entry))
    )
    const selectedCandidates = pendingScan.candidates.filter(
      (entry) =>
        selectedScanPaths.has(entry.path) &&
        !latestLinkedKeys.has(normalizeRuntimePathForComparison(entry.path))
    )
    if (selectedCandidates.length === 0) {
      closeScanDialog()
      toast.info(
        t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
      )
      return
    }
    const endOperation = beginOperation()
    setErrorText(null)
    void (async () => {
      const probedByPath = new Map<string, ProbedMemberMetadata>()
      if (isLocalHost) {
        const sameHostRepoKeys = new Set(
          repos
            .filter((candidate) => getRepoExecutionHostId(candidate) === repoHostId)
            .map((candidate) => normalizeRuntimePathForComparison(candidate.path))
        )
        for (const entry of selectedCandidates) {
          if (
            entry.gitRemoteIdentity ||
            sameHostRepoKeys.has(normalizeRuntimePathForComparison(entry.path))
          ) {
            continue
          }
          const probed = await window.api.projects
            .probeMemberPath({ path: entry.path })
            .catch(() => null)
          if (probed) {
            probedByPath.set(entry.path, {
              displayName: probed.displayName,
              gitRemoteIdentity: probed.gitRemoteIdentity,
              kind: probed.kind
            })
          }
        }
      }
      // Why: re-read after the probe awaits so a concurrent membership edit is not overwritten.
      const latest = readLatestMembership()
      const addedMembers = buildScannedProjectMembers({
        candidates: pendingScan.candidates,
        selectedPaths: selectedScanPaths,
        repos,
        repoHostId,
        existingLinkedPaths: latest.linkedPaths,
        probedByPath
      })
      if (addedMembers.length === 0) {
        closeScanDialog()
        toast.info(
          t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
        )
        return
      }
      const addedCount = await addMembers(addedMembers)
      if (addedCount === null) {
        return
      }
      closeScanDialog()
      if (addedCount === 0) {
        toast.info(
          t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
        )
      } else {
        toast.success(
          t('settings.project.members.refreshAdded', 'Added {{count}} repositories from folder', {
            count: addedCount,
            defaultValue_one: 'Added {{count}} repository from folder'
          })
        )
      }
    })()
      .catch((error: unknown) => {
        setErrorText(readIpcErrorDetail(error) ?? String(error))
      })
      .finally(endOperation)
  }

  return {
    scanning,
    pendingScan,
    selectedScanPaths,
    setSelectedScanPaths,
    closeScanDialog,
    startFolderScan,
    confirmScannedRepositories
  }
}
