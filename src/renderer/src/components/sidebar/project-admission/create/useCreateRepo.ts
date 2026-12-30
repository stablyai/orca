import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { claimIfAdded } from '@/lib/spaces/claim-added-projects'
import { useAppStore } from '@/store/index'
import { useMountedRef } from '@/hooks/useMountedRef'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { markOnboardingProjectAdded } from '@/store/onboarding/onboarding-project-checklist'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { repoCreateErrorText } from './repo-create-error-copy'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { upsertAddedRepoWithProjectHostSetup } from '../completion/add-repo-store-upsert'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  resolveAddRepoRuntimeTarget,
  worktreeRefreshOptions
} from '../host-selection/add-repo-runtime-owner'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  readWslHostWindowsDriveRefusal,
  wslHostWindowsDriveRefusalForPickedPath,
  type WslHostWindowsDriveRefusal
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { typedPathForHostOrRefuse } from '@/runtime/hosts/wsl/typed-wsl-host-path-refusal'
import { withoutPastedWindowsPathWrapping } from '../../../../../../shared/file-access/typed-wsl-host-path'
import type { FolderHandoff } from '../host-selection/use-add-repo-hosted-controller'

export function useCreateRepo(
  fetchWorktrees: (
    repoId: string,
    options?: {
      requireAuthoritative?: boolean
      executionHostId?: ExecutionHostId
    }
  ) => Promise<boolean>,
  closeModal: () => void,
  onGitRepoReady?: (repoId: string, executionHostId?: ExecutionHostId) => void | Promise<void>,
  options: {
    folderHandoff?: FolderHandoff
    hostId?: string | null
    runtimeEnvironmentId?: string | null
    onWindowsDriveRefusal?: (refusal: WslHostWindowsDriveRefusal, kind: 'git' | 'folder') => void
  } = {}
) {
  const { onWindowsDriveRefusal, folderHandoff } = options
  const [createName, setCreateName] = useState('')
  const [createParent, setCreateParent] = useState('')
  const [createKindChoice, setCreateKindChoice] = useState<'git' | 'folder' | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const mountedRef = useMountedRef()
  const hostToken = options.hostId ?? ''
  const hostTokenRef = useRef(hostToken)
  hostTokenRef.current = hostToken

  // Invalidate callbacks when Back or close supersedes the create flow.
  const createGenRef = useRef(0)

  const resetCreateState = useCallback(() => {
    createGenRef.current++
    setCreateName('')
    setCreateParent('')
    setCreateKindChoice(null)
    setCreateError(null)
    setIsCreating(false)
  }, [])

  const handleCreateKindChange = useCallback((kind: 'git' | 'folder') => {
    setCreateKindChoice(kind)
    setCreateError(null)
  }, [])

  const handlePickParent = useCallback(async (): Promise<string | null> => {
    if (options.runtimeEnvironmentId?.trim()) {
      // Native pickers return client-local paths; remote creation requires an explicit host parent path.
      toast.error(
        translate(
          'auto.components.sidebar.AddRepoCreateStep.875dda0995',
          'Enter a host parent path.'
        )
      )
      return null
    }
    const gen = createGenRef.current
    const dir = await window.api.repos.pickDirectory()
    if (dir && gen === createGenRef.current && mountedRef.current) {
      setCreateParent(dir)
      setCreateError(null)
      return dir
    }
    return null
  }, [mountedRef, options.runtimeEnvironmentId])

  const handleCreate = useCallback(
    async (kind: 'git' | 'folder') => {
      const name = createName.trim()
      // Block unresolved hosts so creation cannot silently fall back to this computer.
      if (!name || !createParent.trim() || options.hostId === null) {
        return
      }
      const ownerHostId = options.runtimeEnvironmentId?.trim()
        ? toRuntimeExecutionHostId(options.runtimeEnvironmentId)
        : null
      const access = getWindowsPathAccess(ownerHostId)
      const typedParent = withoutPastedWindowsPathWrapping(createParent.trimStart())
      // A WSL host checks and maps a path pasted from Explorer as the folder picker does.
      const driveRefusal = access ? wslHostWindowsDriveRefusalForPickedPath(typedParent) : null
      if (driveRefusal && onWindowsDriveRefusal) {
        setCreateError(null)
        onWindowsDriveRefusal(driveRefusal, kind)
        return
      }
      const parentPath = typedPathForHostOrRefuse(typedParent, ownerHostId)
      if (parentPath === null) {
        return
      }
      const requestHostToken = hostTokenRef.current
      const gen = ++createGenRef.current
      const isCurrent = (): boolean =>
        gen === createGenRef.current &&
        requestHostToken === hostTokenRef.current &&
        mountedRef.current
      setIsCreating(true)
      setCreateError(null)
      try {
        const target = resolveAddRepoRuntimeTarget(options.runtimeEnvironmentId)
        const claim = claimIfAdded(useAppStore.getState)
        const result =
          target.kind === 'environment'
            ? await callRuntimeRpc(
                target,
                'repo.create',
                {
                  parentPath,
                  name,
                  kind
                },
                // Creating a repo is the user's act: it may wake an idle-stopped WSL host (#46567).
                { timeoutMs: 60_000, wake: true }
              )
            : await window.api.repos.create({
                parentPath,
                name,
                kind
              })
        if ('error' in result) {
          if (!isCurrent()) {
            return
          }
          const refusal =
            'windowsDriveRefusal' in result
              ? readWslHostWindowsDriveRefusal(result.windowsDriveRefusal)
              : null
          if (refusal && onWindowsDriveRefusal) {
            onWindowsDriveRefusal(refusal, kind)
          } else {
            setCreateError(repoCreateErrorText(result))
          }
          return
        }
        const { alreadyPresent: wasDeduped, repo } = upsertAddedRepoWithProjectHostSetup(
          result.repo,
          {
            runtimeEnvironmentId: options.runtimeEnvironmentId
          }
        )
        claim(repo.id)
        if (!isCurrent()) {
          return
        }
        // Existing host-qualified store identity indicates path deduplication; do not claim a new project was created.
        if (wasDeduped) {
          toast.info(
            translate(
              'auto.components.sidebar.AddRepoCreateStep.2c12db1511',
              'Project already added'
            ),
            {
              description: repo.displayName
            }
          )
        } else {
          toast.success(
            translate('auto.components.sidebar.AddRepoCreateStep.5e97f0c4b9', 'Project created'),
            {
              description: repo.displayName
            }
          )
        }
        const ownerOptions = worktreeRefreshOptions(options.runtimeEnvironmentId)
        if (isGitRepoKind(repo)) {
          // Reveal persisted projects even after transient non-authoritative refreshes.
          await fetchWorktrees(repo.id, ownerOptions)
          if (!isCurrent()) {
            return
          }
          await onGitRepoReady?.(repo.id, ownerOptions.executionHostId)
        } else {
          await (ownerOptions.executionHostId
            ? fetchWorktrees(repo.id, {
                executionHostId: ownerOptions.executionHostId
              })
            : fetchWorktrees(repo.id))
          if (!isCurrent()) {
            return
          }
          const folderWorktree = selectWorktreesByRepo(useAppStore.getState())[repo.id]?.find(
            (worktree) =>
              ownerOptions.executionHostId === undefined ||
              worktree.hostId === ownerOptions.executionHostId
          )
          if (folderWorktree && !folderHandoff) {
            activateAndRevealWorktree(folderWorktree.id, {
              sidebarRevealBehavior: 'auto',
              ...(ownerOptions.executionHostId
                ? { executionHostId: ownerOptions.executionHostId }
                : {})
            })
          }
          await markOnboardingProjectAdded('addedFolder')
          if (!isCurrent()) {
            return
          }
          closeModal()
          await folderHandoff?.onProjectAdded(repo.id, ownerOptions.executionHostId)
        }
      } catch (err) {
        if (!isCurrent()) {
          return
        }
        setCreateError(extractIpcErrorMessage(err, String(err)))
      } finally {
        // Only the current invocation may clear loading; stale results must not hide a newer create flow.
        if (isCurrent()) {
          setIsCreating(false)
        }
      }
    },
    [
      createName,
      createParent,
      fetchWorktrees,
      folderHandoff,
      mountedRef,
      closeModal,
      onGitRepoReady,
      onWindowsDriveRefusal,
      options.hostId,
      options.runtimeEnvironmentId
    ]
  )

  return {
    createName,
    createParent,
    createKindChoice,
    createError,
    isCreating,
    setCreateName,
    setCreateParent,
    setCreateKind: handleCreateKindChange,
    setCreateError,
    resetCreateState,
    handlePickParent,
    handleCreate
  }
}
