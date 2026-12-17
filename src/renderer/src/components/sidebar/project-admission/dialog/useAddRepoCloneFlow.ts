import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AddRepoExistingWorkspaceSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getCloneDestinationAutoFill } from '../create/clone-defaults'
import type { AddRepoDialogStep } from './add-repo-dialog-types'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { upsertAddedRepoWithProjectHostSetup } from '../completion/add-repo-store-upsert'
import {
  resolveAddRepoRuntimeTarget,
  worktreeRefreshOptions
} from '../host-selection/add-repo-runtime-owner'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  useCloneFolderOverride,
  type CloneFolderOverride
} from '../clone-folder/use-clone-folder-override'

type ActiveClone = {
  detached: boolean
  cancelled: boolean
  local: boolean
  name: string
  toastId: string
}

export function useAddRepoCloneFlow({
  step,
  hostId,
  activeRuntimeEnvironmentId,
  workspaceDir,
  fetchWorktrees,
  onGitRepoReady
}: {
  step: AddRepoDialogStep
  /** The dialog's chosen host; null while it is unresolved, which blocks the clone. */
  hostId?: string | null
  activeRuntimeEnvironmentId: string | null | undefined
  workspaceDir: string | null | undefined
  fetchWorktrees: (
    repoId: string,
    options?: {
      requireAuthoritative?: boolean
      executionHostId?: ExecutionHostId
    }
  ) => Promise<unknown>
  onGitRepoReady: (
    repoId: string,
    source: AddRepoExistingWorkspaceSource,
    executionHostId?: ExecutionHostId
  ) => Promise<void>
}): {
  cloneUrl: string
  cloneDestination: string
  cloneError: string | null
  cloneFolder: CloneFolderOverride | null
  cloneProgress: { phase: string; percent: number } | null
  isCloning: boolean
  changeCloneUrl: (url: string) => void
  changeCloneDestination: (destination: string) => void
  changeCloneFolderName: (name: string) => void
  setCloneError: Dispatch<SetStateAction<string | null>>
  resetCloneFlow: () => void
  detachCloneToBackground: () => void
  handlePickDestination: () => Promise<void>
  handleClone: () => Promise<void>
} {
  const [cloneUrl, setCloneUrl] = useState('')
  const [cloneDestination, setCloneDestination] = useState('')
  const [isCloning, setIsCloning] = useState(false)
  const [cloneError, setCloneError] = useState<string | null>(null)
  const { cloneFolder, cloneArgs, setCloneFolderName, resetCloneFolder, checkCloneFolderTaken } =
    useCloneFolderOverride(cloneUrl, cloneDestination)
  const [cloneProgress, setCloneProgress] = useState<{
    phase: string
    percent: number
  } | null>(null)
  const hostToken = activeRuntimeEnvironmentId?.trim() ?? ''
  const hostTokenRef = useRef(hostToken)
  hostTokenRef.current = hostToken
  // Reject stale callbacks after a clone flow is reset or superseded.
  const cloneGenRef = useRef(0)
  const activeCloneRef = useRef<ActiveClone | null>(null)
  // Allow late settings hydration to fill the default once per clone-step entry.
  const [cloneStepAutoFilled, setCloneStepAutoFilled] = useState(false)

  useEffect(() => {
    if (!isCloning) {
      return
    }
    return window.api.repos.onCloneProgress(setCloneProgress)
  }, [isCloning])

  const cloneDestinationAutoFill = getCloneDestinationAutoFill({
    step,
    cloneDestination,
    activeRuntimeEnvironmentId,
    workspaceDir,
    cloneStepAutoFilled
  })
  if (step !== 'clone') {
    if (cloneStepAutoFilled) {
      setCloneStepAutoFilled(false)
    }
  } else if (cloneDestinationAutoFill) {
    // Late defaults may seed local destinations; remote clone paths remain user-entered.
    setCloneStepAutoFilled(true)
    setCloneDestination(cloneDestinationAutoFill.destination)
  }

  const resetCloneFlow = useCallback((): void => {
    const clone = activeCloneRef.current
    activeCloneRef.current = null
    // Back or a host switch cancels this dialog's clone; a backgrounded one is left running.
    if (clone && !clone.detached && clone.local) {
      void window.api.repos.cloneAbort()
    }
    cloneGenRef.current++
    setCloneUrl('')
    setCloneDestination('')
    setIsCloning(false)
    setCloneError(null)
    resetCloneFolder()
    setCloneProgress(null)
  }, [resetCloneFolder])

  // Each edit clears the last clone failure, which no longer describes these inputs.
  const changeCloneUrl = useCallback((url: string): void => {
    setCloneUrl(url)
    setCloneError(null)
  }, [])
  const changeCloneDestination = useCallback((destination: string): void => {
    setCloneDestination(destination)
    setCloneError(null)
  }, [])
  const changeCloneFolderName = useCallback(
    (name: string): void => {
      setCloneFolderName(name)
      setCloneError(null)
    },
    [setCloneFolderName]
  )

  const handlePickDestination = useCallback(async (): Promise<void> => {
    if (activeRuntimeEnvironmentId?.trim()) {
      // Native folder pickers return client-local paths; remote clone destinations must name paths on their host.
      toast.error(
        translate(
          'auto.components.sidebar.useAddRepoCloneFlow.0dc4d1b657',
          'Enter a host path for the clone destination.'
        )
      )
      return
    }
    const gen = cloneGenRef.current
    const dir = await window.api.repos.pickDirectory()
    if (dir && gen === cloneGenRef.current) {
      setCloneDestination(dir)
      setCloneError(null)
    }
  }, [activeRuntimeEnvironmentId])

  const handleClone = useCallback(async (): Promise<void> => {
    // Why: without a resolved host the clone below would land on this computer.
    if (!cloneArgs.url || !cloneArgs.destination || hostId === null) {
      return
    }
    const requestHostToken = hostTokenRef.current
    const gen = ++cloneGenRef.current
    const target = resolveAddRepoRuntimeTarget(activeRuntimeEnvironmentId)
    const clone: ActiveClone = {
      detached: false,
      cancelled: false,
      local: target.kind !== 'environment',
      name: cloneArgs.url,
      toastId: `add-repo-clone-${gen}`
    }
    const isCurrent = (): boolean =>
      !clone.detached && gen === cloneGenRef.current && requestHostToken === hostTokenRef.current
    setIsCloning(true)
    setCloneError(null)
    setCloneProgress(null)
    try {
      if (await checkCloneFolderTaken(target, isCurrent)) {
        return
      }
      activeCloneRef.current = clone
      const repo =
        target.kind === 'environment'
          ? // Cloning is the user's act: it may wake an idle-stopped WSL host (#46567).
            (
              await callRuntimeRpc<{ repo: Repo }>(target, 'repo.clone', cloneArgs, {
                timeoutMs: 10 * 60_000,
                wake: true
              })
            ).repo
          : await window.api.repos.clone(cloneArgs)
      if (!isCurrent() && !clone.detached) {
        return
      }
      const { repo: ownedRepo } = upsertAddedRepoWithProjectHostSetup(repo, {
        runtimeEnvironmentId: activeRuntimeEnvironmentId
      })
      toast.success(
        translate('auto.components.sidebar.useAddRepoCloneFlow.4d0013cc93', 'Repository cloned'),
        {
          id: clone.toastId,
          description: ownedRepo.displayName,
          action: undefined,
          duration: undefined
        }
      )
      // A persisted repo should still reveal after a transient non-authoritative refresh.
      const ownerOptions = worktreeRefreshOptions(activeRuntimeEnvironmentId)
      await fetchWorktrees(ownedRepo.id, ownerOptions)
      if (!isCurrent()) {
        return
      }
      await onGitRepoReady(ownedRepo.id, 'clone_url', ownerOptions.executionHostId)
    } catch (err) {
      const message = extractIpcErrorMessage(err, String(err))
      if (clone.detached) {
        if (clone.cancelled) {
          toast.dismiss(clone.toastId)
        } else {
          toast.error(
            translate('auto.components.sidebar.useAddRepoCloneFlow.cloneFailed', 'Clone failed'),
            { id: clone.toastId, description: message, action: undefined, duration: undefined }
          )
        }
        return
      }
      if (!isCurrent()) {
        return
      }
      setCloneError(message)
    } finally {
      if (activeCloneRef.current === clone) {
        activeCloneRef.current = null
      }
      if (isCurrent()) {
        setIsCloning(false)
      }
    }
  }, [
    activeRuntimeEnvironmentId,
    checkCloneFolderTaken,
    cloneArgs,
    fetchWorktrees,
    hostId,
    onGitRepoReady
  ])

  // Closing the dialog keeps the clone running; a toast reports progress and offers Cancel.
  const detachCloneToBackground = useCallback((): void => {
    const clone = activeCloneRef.current
    if (!clone || clone.detached) {
      return
    }
    clone.detached = true
    activeCloneRef.current = null
    toast.loading(
      translate(
        'auto.components.sidebar.useAddRepoCloneFlow.cloningInBackground',
        'Cloning in the background…'
      ),
      {
        id: clone.toastId,
        description: clone.name,
        duration: Infinity,
        action: clone.local
          ? {
              label: translate('auto.components.sidebar.useAddRepoCloneFlow.cancelClone', 'Cancel'),
              onClick: () => {
                clone.cancelled = true
                void window.api.repos.cloneAbort()
              }
            }
          : undefined
      }
    )
  }, [])

  return {
    cloneUrl,
    cloneDestination,
    cloneError,
    cloneFolder,
    cloneProgress,
    isCloning,
    changeCloneUrl,
    changeCloneDestination,
    changeCloneFolderName,
    setCloneError,
    resetCloneFlow,
    detachCloneToBackground,
    handlePickDestination,
    handleClone
  }
}
