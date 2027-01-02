import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMountedRef } from '@/hooks/useMountedRef'
import { addServerSshProject } from '@/runtime/hosts/ssh/server-ssh-project-add'
import { connectRuntimeEnvironmentSshTarget } from '@/runtime/hosts/ssh/runtime-environment-ssh-state'
import {
  loadServerSshTargets,
  withServerSshStates,
  type RemoteRepoTarget
} from '../host-selection/add-repo-server-ssh-targets'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { formatSshUserFacingError } from '@/components/settings/ssh/targets/ssh-user-facing-error'
import { upsertAddedRepoWithProjectHostSetup } from '../completion/add-repo-store-upsert'
import { worktreeRefreshOptions } from '../host-selection/add-repo-runtime-owner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  openFolderConfirmation,
  type FolderHandoff
} from '../host-selection/use-add-repo-hosted-controller'

export function useRemoteRepo(
  fetchWorktrees: (
    repoId: string,
    options?: {
      requireAuthoritative?: boolean
      executionHostId?: ExecutionHostId
    }
  ) => Promise<unknown>,
  setStep: (step: 'add' | 'clone' | 'remote' | 'create' | 'nested') => void,
  closeModal: () => void,
  onGitRepoReady: (repoId: string, executionHostId?: ExecutionHostId) => void | Promise<void>,
  /** A paired server: its own SSH hosts are listed, browsed and added by that server only. */
  serverEnvironmentId: string | null,
  folderHandoff?: FolderHandoff
) {
  const [sshTargets, setSshTargets] = useState<RemoteRepoTarget[]>([])
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null)
  const [remotePath, setRemotePath] = useState('~/')
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [isAddingRemote, setIsAddingRemote] = useState(false)
  const remoteGenRef = useRef(0)
  // Separate from adds: reloading the list after sharing a host must not abandon an add in progress.
  const targetLoadGenRef = useRef(0)
  const mountedRef = useMountedRef()

  const resetRemoteState = useCallback(() => {
    remoteGenRef.current++
    targetLoadGenRef.current++
    setSshTargets([])
    setSelectedTargetId(null)
    setRemotePath('~/')
    setRemoteError(null)
    setIsAddingRemote(false)
  }, [])

  const handleOpenRemoteStep = useCallback(
    async (preferredTargetId?: string | null) => {
      if (!serverEnvironmentId) {
        return
      }
      const gen = ++targetLoadGenRef.current
      setStep('remote')
      setRemoteError(null)
      try {
        const withState = await loadServerSshTargets(serverEnvironmentId)
        if (gen !== targetLoadGenRef.current) {
          return
        }
        setSshTargets(withState)
        const preferred = preferredTargetId
          ? withState.find((t) => t.id === preferredTargetId)
          : undefined
        const connected = withState.find((t) => t.state?.status === 'connected')
        if (preferred) {
          setSelectedTargetId(preferred.id)
          return
        }
        // A reload after sharing or adding a host must not move the path entered for another one.
        setSelectedTargetId((current) =>
          current && withState.some((t) => t.id === current) ? current : (connected?.id ?? current)
        )
      } catch (error) {
        if (gen !== targetLoadGenRef.current) {
          return
        }
        setSshTargets([])
        setRemoteError(extractIpcErrorMessage(error, String(error)))
      }
    },
    [serverEnvironmentId, setStep]
  )

  const serverSshStates = useAppStoreKey('sshStateByEnvironment', (sshStateByEnvironment) =>
    serverEnvironmentId
      ? sshStateByEnvironment.get(serverEnvironmentId)?.connectionStates
      : undefined
  )
  // Derive display from pushed server SSH state while the step remains open.
  const displayedSshTargets = useMemo(
    () => withServerSshStates(sshTargets, serverSshStates),
    [serverSshStates, sshTargets]
  )

  const handleConnectTarget = useCallback(
    async (targetId: string) => {
      if (!serverEnvironmentId) {
        return
      }
      try {
        const state = await connectRuntimeEnvironmentSshTarget(serverEnvironmentId, targetId)
        if (state) {
          setSshTargets((prev) => prev.map((t) => (t.id === targetId ? { ...t, state } : t)))
          setSelectedTargetId((curr) => (state.status === 'connected' ? (curr ?? targetId) : curr))
        }
      } catch (err) {
        toast.error(
          err instanceof Error
            ? formatSshUserFacingError(err.message)
            : translate('auto.components.sidebar.AddRepoSteps.3e64e8a70d', 'Connection failed')
        )
      }
    },
    [serverEnvironmentId]
  )

  const handleAddRemoteRepo = useCallback(async () => {
    if (!serverEnvironmentId || !selectedTargetId || !remotePath.trim()) {
      return
    }

    const trimmedRemotePath = remotePath.trim()
    const gen = ++remoteGenRef.current
    setIsAddingRemote(true)
    setRemoteError(null)
    await runWithFinally(
      async () => {
        try {
          const added = await addServerSshProject(serverEnvironmentId, {
            connectionId: selectedTargetId,
            remotePath: trimmedRemotePath
          })
          const { alreadyPresent, repo } = upsertAddedRepoWithProjectHostSetup(added.repo, {
            runtimeEnvironmentId: added.runtimeEnvironmentId
          })

          const ownerOptions = worktreeRefreshOptions(added.runtimeEnvironmentId)
          if (alreadyPresent) {
            appStoreActions.clearOrcaHookTrustForRepo(repo.id, ownerOptions.executionHostId, {
              silent: true
            })
          }

          if (!mountedRef.current || gen !== remoteGenRef.current) {
            return
          }
          toast.success(
            translate(
              'auto.components.sidebar.AddRepoSteps.df8b0e6c22',
              'Project added on SSH host'
            ),
            { description: repo.displayName }
          )
          // The repo is persisted; a non-authoritative SSH refresh must not strand the dialog.
          await fetchWorktrees(repo.id, ownerOptions)
          if (!mountedRef.current || gen !== remoteGenRef.current) {
            return
          }
          await onGitRepoReady(repo.id, ownerOptions.executionHostId)
        } catch (err) {
          if (!mountedRef.current || gen !== remoteGenRef.current) {
            return
          }
          const message = extractIpcErrorMessage(err, String(err))
          if (message.includes('Not a valid git repository')) {
            // Match local adds: confirm non-git feature limits before handing off to a folder workspace.
            closeModal()
            openFolderConfirmation(folderHandoff, {
              folderPath: trimmedRemotePath,
              connectionId: selectedTargetId,
              runtimeEnvironmentId: serverEnvironmentId
            })
            return
          }
          setRemoteError(message)
        }
      },
      () => {
        if (mountedRef.current && gen === remoteGenRef.current) {
          setIsAddingRemote(false)
        }
      }
    )
  }, [
    serverEnvironmentId,
    selectedTargetId,
    remotePath,
    fetchWorktrees,
    folderHandoff,
    mountedRef,
    closeModal,
    onGitRepoReady
  ])

  return {
    sshTargets: displayedSshTargets,
    selectedTargetId,
    remotePath,
    remoteError,
    isAddingRemote,
    selectRemoteTarget(id: string) {
      remoteGenRef.current++
      setIsAddingRemote(false)
      setSelectedTargetId(id)
      setRemoteError(null)
    },
    setRemotePath,
    setRemoteError,
    resetRemoteState,
    handleOpenRemoteStep,
    handleAddRemoteRepo,
    handleConnectTarget
  }
}
