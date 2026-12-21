import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { toast } from 'sonner'
import { markOnboardingProjectAdded } from '@/components/onboarding/onboarding-project-checklist'
import { createCloneActivity, type CloneActivity } from './clone-activity'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AddRepoExistingWorkspaceSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { normalizeGitRemoteUrl } from '../../../../../../shared/git/remotes/git-remote-identity'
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

export function useAddRepoCloneFlow({
  step,
  hostId,
  hostLabel,
  activeRuntimeEnvironmentId,
  workspaceDir,
  fetchWorktrees,
  onGitRepoReady
}: {
  step: AddRepoDialogStep
  /** The dialog's chosen host; null while it is unresolved, which blocks the clone. */
  hostId?: string | null
  hostLabel: string | null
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
  cloneActivity: CloneActivity | null
  changeCloneUrl: (url: string) => void
  changeCloneDestination: (destination: string) => void
  changeCloneFolderName: (name: string) => void
  setCloneError: Dispatch<SetStateAction<string | null>>
  resetCloneFlow: () => void
  handlePickDestination: () => Promise<void>
  handleClone: () => Promise<void>
} {
  const [cloneUrl, setCloneUrl] = useState('')
  const [cloneDestination, setCloneDestination] = useState('')
  const [cloneActivity, setCloneActivity] = useState<CloneActivity | null>(null)
  const activeCloneRef = useRef<ReturnType<typeof createCloneActivity> | null>(null)
  const [cloneError, setCloneError] = useState<string | null>(null)
  const { cloneFolder, cloneArgs, setCloneFolderName, resetCloneFolder, resolveCloneFolder } =
    useCloneFolderOverride(cloneUrl, cloneDestination)
  const hostToken = activeRuntimeEnvironmentId?.trim() ?? ''
  const hostTokenRef = useRef(hostToken)
  hostTokenRef.current = hostToken
  // Reject stale callbacks after a clone flow is reset or superseded.
  const cloneGenRef = useRef(0)
  // Allow late settings hydration to fill the default once per clone-step entry.
  const [cloneStepAutoFilled, setCloneStepAutoFilled] = useState(false)

  const detachClone = useCallback(() => {
    cloneGenRef.current++
    activeCloneRef.current?.minimize()
    activeCloneRef.current = null
  }, [])
  useEffect(() => detachClone, [detachClone])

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
    detachClone()
    setCloneUrl('')
    setCloneDestination('')
    setCloneActivity(null)
    setCloneError(null)
    resetCloneFolder()
  }, [detachClone, resetCloneFolder])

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
    const isCurrent = (): boolean =>
      gen === cloneGenRef.current && requestHostToken === hostTokenRef.current
    setCloneActivity({ stage: 'checking' })
    setCloneError(null)
    let request: ReturnType<typeof createCloneActivity> | undefined
    try {
      const target = resolveAddRepoRuntimeTarget(activeRuntimeEnvironmentId)
      const folder = await resolveCloneFolder(target, isCurrent)
      if (!folder || !isCurrent()) {
        return
      }
      const details = {
        folderName: folder.folderName ?? normalizeGitRemoteUrl(cloneArgs.url)?.split('/').at(-1),
        destination: cloneArgs.destination,
        hostLabel: target.kind === 'environment' ? hostLabel : null
      }
      request = createCloneActivity(details, target.kind === 'local', setCloneActivity)
      activeCloneRef.current = request
      const repo =
        target.kind === 'environment'
          ? // Cloning is the user's act: it may wake an idle-stopped WSL host (#46567).
            (
              await callRuntimeRpc<{ repo: Repo }>(target, 'repo.clone', cloneArgs, {
                timeoutMs: 10 * 60_000,
                wake: true
              })
            ).repo
          : await window.api.repos.clone({ ...cloneArgs, cloneId: request.id })

      const { repo: ownedRepo } = upsertAddedRepoWithProjectHostSetup(repo, {
        runtimeEnvironmentId: activeRuntimeEnvironmentId
      })
      // Once registered, the normal project row owns workspace loading and any scan errors.
      request.dispose()
      request = undefined
      if (isCurrent()) {
        activeCloneRef.current = null
        setCloneActivity({ ...details, stage: 'adding' })
      }
      const ownerOptions = worktreeRefreshOptions(activeRuntimeEnvironmentId)
      await fetchWorktrees(ownedRepo.id, ownerOptions)
      if (!isCurrent()) {
        void markOnboardingProjectAdded('addedRepo')
        return
      }
      setCloneActivity({ ...details, stage: 'opening' })
      await onGitRepoReady(ownedRepo.id, 'clone_url', ownerOptions.executionHostId)
    } catch (err) {
      const message = extractIpcErrorMessage(err, String(err))
      if (!request?.fail(message) && isCurrent()) {
        setCloneError(message)
      }
    } finally {
      request?.dispose()
      if (isCurrent()) {
        activeCloneRef.current = null
        setCloneActivity(null)
      }
    }
  }, [
    activeRuntimeEnvironmentId,
    resolveCloneFolder,
    cloneArgs,
    fetchWorktrees,
    hostId,
    hostLabel,
    onGitRepoReady
  ])

  return {
    cloneUrl,
    cloneDestination,
    cloneError,
    cloneFolder,
    cloneActivity,
    changeCloneUrl,
    changeCloneDestination,
    changeCloneFolderName,
    setCloneError,
    resetCloneFlow,
    handlePickDestination,
    handleClone
  }
}
