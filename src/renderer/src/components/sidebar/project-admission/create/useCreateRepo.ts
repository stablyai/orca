import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useMountedRef } from '@/hooks/useMountedRef'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { markOnboardingProjectAdded } from '@/components/onboarding/onboarding-project-checklist'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo, RepoKind } from '../../../../../../shared/repository/repo-types'
import type { RepoCreateFailure } from '../../../../../../shared/repository/creation/repo-create-failure-copy'
import { repoCreateErrorText } from './repo-create-error-copy'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { upsertAddedRepoWithProjectHostSetup } from '../completion/add-repo-store-upsert'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  resolveAddRepoRuntimeTarget,
  worktreeRefreshOptions
} from '../host-selection/add-repo-runtime-owner'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  readWslHostWindowsDriveRefusal,
  type WslHostWindowsDriveRefusal
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'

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
    hostId?: string | null
    runtimeEnvironmentId?: string | null
    onWindowsDriveRefusal?: (refusal: WslHostWindowsDriveRefusal) => void
  } = {}
) {
  const { onWindowsDriveRefusal } = options
  const [createName, setCreateName] = useState('')
  const [createParent, setCreateParent] = useState('')
  const [createKind, setCreateKind] = useState<RepoKind>('git')
  const [createError, setCreateError] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const mountedRef = useMountedRef()
  const setCreateNameAndClearError = useCallback((value: string) => {
    setCreateName(value)
    setCreateError(null)
  }, [])
  const setCreateKindAndClearError = useCallback((kind: RepoKind) => {
    setCreateKind(kind)
    setCreateError(null)
  }, [])
  const hostToken = options.hostId ?? ''
  const hostTokenRef = useRef(hostToken)
  hostTokenRef.current = hostToken

  // Invalidate callbacks when Back or close supersedes the create flow.
  const createGenRef = useRef(0)
  const activeCreateRef = useRef<number | null>(null)
  const createdFoldersRef = useRef(new Map<string, Repo>())

  const resetCreateState = useCallback(() => {
    createGenRef.current++
    activeCreateRef.current = null
    createdFoldersRef.current.clear()
    setCreateName('')
    setCreateParent('')
    setCreateKind('git')
    setCreateError(null)
    setIsCreating(false)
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

  const handleCreate = useCallback(async () => {
    const name = createName.trim()
    const parentPath = createParent.trim()
    // Block unresolved hosts so creation cannot silently fall back to this computer.
    if (!name || !parentPath || options.hostId === null || activeCreateRef.current !== null) {
      return
    }
    const requestHostToken = hostTokenRef.current
    const gen = ++createGenRef.current
    activeCreateRef.current = gen
    const creationKey = JSON.stringify([
      requestHostToken,
      options.runtimeEnvironmentId,
      parentPath,
      name,
      createKind
    ])
    const isCurrent = (): boolean =>
      gen === createGenRef.current &&
      requestHostToken === hostTokenRef.current &&
      mountedRef.current
    setIsCreating(true)
    setCreateError(null)
    try {
      let repo = createdFoldersRef.current.get(creationKey)
      if (!repo) {
        const target = resolveAddRepoRuntimeTarget(options.runtimeEnvironmentId)
        const result =
          target.kind === 'environment'
            ? await callRuntimeRpc<
                { repo: Repo } | (RepoCreateFailure & { windowsDriveRefusal?: unknown })
              >(
                target,
                'repo.create',
                {
                  parentPath,
                  name,
                  kind: createKind
                },
                // Creating a repo is the user's act: it may wake an idle-stopped WSL host (#46567).
                { timeoutMs: 60_000, wake: true }
              )
            : await window.api.repos.create({
                parentPath,
                name,
                kind: createKind
              })
        if (!isCurrent()) {
          return
        }
        if ('error' in result) {
          const refusal =
            'windowsDriveRefusal' in result
              ? readWslHostWindowsDriveRefusal(result.windowsDriveRefusal)
              : null
          if (refusal && onWindowsDriveRefusal) {
            onWindowsDriveRefusal(refusal)
          } else {
            setCreateError(repoCreateErrorText(result))
          }
          return
        }
        const { alreadyPresent: wasDeduped, repo: addedRepo } = upsertAddedRepoWithProjectHostSetup(
          result.repo,
          {
            runtimeEnvironmentId: options.runtimeEnvironmentId
          }
        )
        repo = addedRepo
        if (!isGitRepoKind(repo)) {
          createdFoldersRef.current.set(creationKey, repo)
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
        // Folder projects activate their synthetic root before close, matching the add-folder path.
        const refreshed = await (ownerOptions.executionHostId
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
        const activated =
          refreshed &&
          folderWorktree &&
          activateAndRevealWorktree(folderWorktree.id, {
            sidebarRevealBehavior: 'auto',
            ...(ownerOptions.executionHostId
              ? { executionHostId: ownerOptions.executionHostId }
              : {})
          })
        if (!activated) {
          setCreateError(
            translate(
              'auto.components.sidebar.AddRepoCreateStep.createdFolderNotOpened',
              'Project created, but could not be opened. Retry to open it without creating another project.'
            )
          )
          return
        }
        await markOnboardingProjectAdded('addedFolder')
        closeModal()
      }
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      setCreateError(
        createdFoldersRef.current.has(creationKey)
          ? translate(
              'auto.components.sidebar.AddRepoCreateStep.createdFolderNotOpened',
              'Project created, but could not be opened. Retry to open it without creating another project.'
            )
          : extractIpcErrorMessage(err, String(err))
      )
    } finally {
      if (activeCreateRef.current === gen) {
        activeCreateRef.current = null
      }
      // Only the current invocation may clear loading; stale results must not hide a newer create flow.
      if (isCurrent()) {
        setIsCreating(false)
      }
    }
  }, [
    createName,
    createParent,
    createKind,
    fetchWorktrees,
    mountedRef,
    closeModal,
    onGitRepoReady,
    onWindowsDriveRefusal,
    options.hostId,
    options.runtimeEnvironmentId
  ])

  return {
    createName,
    createParent,
    createKind,
    createError,
    isCreating,
    setCreateName: setCreateNameAndClearError,
    setCreateParent,
    setCreateKind: setCreateKindAndClearError,
    setCreateError,
    resetCreateState,
    handlePickParent,
    handleCreate
  }
}
