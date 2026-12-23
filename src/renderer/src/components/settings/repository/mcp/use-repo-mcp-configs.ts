// A repo's MCP config files on its host: read, opened in the editor, or a starter created. The
// Repository settings sections that list them (MCP configs, MCP servers) share it.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { composeWorktreeId, getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  canInspectLocalMcpConfigRoot,
  inspectMcpConfigContent,
  MCP_CONFIG_CANDIDATES,
  MCP_STARTER_CONFIG
} from '../../../../../../shared/mcp/configuration/mcp-config'
import { useAppStore } from '../../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStoreWithHostStatuses } from '../../../../store/slices/runtime-status/views/use-runtime-status-view'
import { selectRuntimeAwareSshStatus } from '../../../../store/slices/ssh/runtime-environment-ssh-selectors'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '../../../../store/slices/worktrees/listing/worktree-host-ownership'
import { joinPath } from '../../../../lib/path'
import { extractIpcErrorMessage } from '../../../../runtime/errors/ipc-error'
import { isWindowsUserAgent } from '../../../../app-shell/platform/user-agent-platform'
import { loadMcpConfigInspections } from '../../../../runtime/mcp/configuration/mcp-config-inspection'
import type { LoadedMcpConfigInspection } from '../../../../runtime/mcp/configuration/mcp-config-inspection'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { captureDirectSshMutationExpectation } from '@/runtime/hosts/ssh/ssh-mutation-expectation'
import { writeRuntimeFile } from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  assertFileWriteApplied,
  missingOrIdenticalPrecondition
} from '../../../../../../shared/file-write/file-write-disk-precondition'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { appStoreActions } from '@/store/actions'

const EMPTY_WORKTREES: Worktree[] = []

export function useRepoMcpConfigs(repo: Repo) {
  const t = useTranslate()
  const openFile = appStoreActions.openFile
  const setActiveView = appStoreActions.setActiveView
  const setActiveWorktree = appStoreActions.setActiveWorktree
  const ensureWorktreeRootGroup = appStoreActions.ensureWorktreeRootGroup
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const repos = useAppStoreKey('repos')
  const allWorktreesForRepo = useAppStore(
    (state) => selectWorktreesByRepo(state)[repo.id] ?? EMPTY_WORKTREES
  )
  // Paths belong to the repo row’s host, independent of focused host.
  const repoHostId = getRepoExecutionHostId(repo)
  const repoHost = parseExecutionHostId(repoHostId)
  const runtimeEnvironmentId = repoHost?.kind === 'runtime' ? repoHost.environmentId : null
  const connectionId = getRepoSshConnectionId(repo) ?? undefined
  const worktreesForRepo = useMemo(() => {
    const options = worktreeHostMatchOptions({ repos }, repo.id, repoHostId)
    return allWorktreesForRepo.filter((worktree) =>
      worktreeMatchesHost(worktree, repoHostId, options)
    )
  }, [allWorktreesForRepo, repo.id, repoHostId, repos])
  const sshConnectionStatus = useAppStoreWithHostStatuses((state, statuses) =>
    connectionId
      ? selectRuntimeAwareSshStatus(state, statuses, runtimeEnvironmentId, connectionId)
      : null
  )
  const [configs, setConfigs] = useState<LoadedMcpConfigInspection[]>([])
  const [loading, setLoading] = useState(true)
  const [createConfirm, setCreateConfirm] = useState(false)
  const createConfirmResetTimerRef = useRef<number | null>(null)
  const loadGenerationRef = useRef(0)
  const mountedRef = useMountedRef()
  const [inspectionUnavailableMessage, setInspectionUnavailableMessage] = useState<string | null>(
    null
  )

  const isWindows = isWindowsUserAgent()
  const targetWorktree = useMemo((): Pick<Worktree, 'id' | 'path' | 'hostId'> => {
    if (activeWorktreeId && getRepoIdFromWorktreeId(activeWorktreeId) === repo.id) {
      const active = worktreesForRepo.find((worktree) => worktree.id === activeWorktreeId)
      if (active) {
        return active
      }
      // Another host’s active row cannot lend this repo its worktree ID.
      if (!allWorktreesForRepo.some((worktree) => worktree.id === activeWorktreeId)) {
        return { id: activeWorktreeId, path: repo.path }
      }
    }
    return (
      worktreesForRepo.find((worktree) => worktree.isMainWorktree) ??
      worktreesForRepo.find((worktree) => worktree.path === repo.path) ??
      worktreesForRepo[0] ?? { id: composeWorktreeId(repo.id, repo.path), path: repo.path }
    )
  }, [activeWorktreeId, allWorktreesForRepo, repo.id, repo.path, worktreesForRepo])
  const targetWorktreeId = targetWorktree.id
  const targetRootPath = targetWorktree.path
  const targetHostId = getWorktreeExecutionHostId(targetWorktree, repo)
  const fileContext = useMemo(
    (): RuntimeFileOperationArgs => ({
      target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
      worktreeId: targetWorktreeId,
      worktreePath: targetRootPath,
      connectionId
    }),
    [connectionId, runtimeEnvironmentId, targetRootPath, targetWorktreeId]
  )
  const detectedCount = useMemo(() => configs.filter((config) => config.exists).length, [configs])
  const inspectionUnavailable = inspectionUnavailableMessage !== null
  const visibleConfigs = useMemo(
    () =>
      inspectionUnavailable
        ? []
        : configs.filter(
            (config) => config.exists || config.status === 'invalid' || config.readError
          ),
    [configs, inspectionUnavailable]
  )
  const missingConfigs = useMemo(
    () =>
      configs.filter(
        (config) => !config.exists && config.status === 'missing' && !config.readError
      ),
    [configs]
  )
  const missingInspections = useMemo(
    () =>
      MCP_CONFIG_CANDIDATES.map((candidate): LoadedMcpConfigInspection => ({
        ...inspectMcpConfigContent(candidate, null),
        absolutePath: joinPath(targetRootPath, candidate.relativePath)
      })),
    [targetRootPath]
  )
  const canCreateStarter = detectedCount === 0 && !inspectionUnavailable

  const loadConfigs = useCallback(async (): Promise<void> => {
    if (!mountedRef.current) {
      return
    }
    const generation = ++loadGenerationRef.current
    const isCurrent = (): boolean => mountedRef.current && loadGenerationRef.current === generation
    const failUnavailable = (message: string): void => {
      if (isCurrent()) {
        setConfigs(missingInspections)
        setInspectionUnavailableMessage(message)
      }
    }
    setLoading(true)
    setInspectionUnavailableMessage(null)

    // `.finally`, not try/finally: React Compiler can't compile a finally clause.
    await (async (): Promise<void> => {
      try {
        if (connectionId && sshConnectionStatus !== 'connected') {
          return failUnavailable(
            translate(
              'settings.mcp.connectSshToInspect',
              'Connect this SSH repo to inspect or add MCP configs.'
            )
          )
        }
        const isDesktopPath = !connectionId && !runtimeEnvironmentId
        if (isDesktopPath && !canInspectLocalMcpConfigRoot(targetRootPath, isWindows)) {
          return failUnavailable(
            translate(
              'settings.mcp.workspacePathUnavailable',
              'This workspace path is not available from this host.'
            )
          )
        }
        if (isDesktopPath && !(await window.api.shell.pathExists(targetRootPath))) {
          return failUnavailable(
            translate(
              'settings.mcp.workspacePathMissing',
              'This workspace path is not available on disk.'
            )
          )
        }
        const next = await loadMcpConfigInspections(targetRootPath, fileContext)
        if (isCurrent()) {
          setConfigs(next)
        }
      } catch (error) {
        failUnavailable(
          extractIpcErrorMessage(
            error,
            translate('settings.mcp.inspectConfigsFailed', 'Unable to inspect MCP configs.')
          )
        )
      }
    })().finally(() => {
      if (isCurrent()) {
        setLoading(false)
      }
    })
  }, [
    connectionId,
    fileContext,
    isWindows,
    missingInspections,
    mountedRef,
    runtimeEnvironmentId,
    sshConnectionStatus,
    targetRootPath
  ])

  const clearCreateConfirmResetTimer = useCallback((): void => {
    window.clearTimeout(createConfirmResetTimerRef.current ?? undefined)
    createConfirmResetTimerRef.current = null
  }, [])

  useEffect(() => void loadConfigs(), [loadConfigs])

  useLayoutEffect(() => {
    setCreateConfirm(false)
    return clearCreateConfirmResetTimer
  }, [clearCreateConfirmResetTimer, targetHostId, targetWorktreeId, targetRootPath])

  const openConfigFile = (filePath: string, relativePath: string): void => {
    setActiveWorktree(targetWorktreeId, targetHostId)
    const targetGroupId = ensureWorktreeRootGroup(targetWorktreeId)
    openFile(
      {
        filePath,
        relativePath,
        worktreeId: targetWorktreeId,
        language: 'json',
        runtimeEnvironmentId,
        mode: 'edit'
      },
      { targetGroupId, suppressActiveRuntimeFallback: runtimeEnvironmentId === null }
    )
    setActiveView('terminal')
  }

  const handleOpen = (config: LoadedMcpConfigInspection): void => {
    openConfigFile(config.absolutePath, config.candidate.relativePath)
  }

  const handleCreateStarter = async (): Promise<void> => {
    if (!createConfirm) {
      clearCreateConfirmResetTimer()
      setCreateConfirm(true)
      createConfirmResetTimerRef.current = window.setTimeout(() => {
        createConfirmResetTimerRef.current = null
        if (mountedRef.current) {
          setCreateConfirm(false)
        }
      }, 3000)
      return
    }

    const target = joinPath(targetRootPath, '.mcp.json')
    try {
      const sshExpectation = connectionId
        ? captureDirectSshMutationExpectation(
            useAppStore.getState(),
            connectionId,
            runtimeEnvironmentId
          )
        : {}
      // Create only root workspace config; avoid agent-specific layouts and refuse to overwrite files created since the listing.
      assertFileWriteApplied(
        await writeRuntimeFile(
          { ...fileContext, ...sshExpectation },
          target,
          MCP_STARTER_CONFIG,
          undefined,
          missingOrIdenticalPrecondition(MCP_STARTER_CONFIG)
        )
      )
      clearCreateConfirmResetTimer()
      if (mountedRef.current) {
        setCreateConfirm(false)
      }
      await loadConfigs()
      openConfigFile(target, '.mcp.json')
      toast.success(
        t('auto.components.settings.McpConfigSection.1f3665e35a', 'MCP config created'),
        {
          description: t('auto.components.settings.McpConfigSection.9ee215caf6', '.mcp.json')
        }
      )
    } catch (error) {
      toast.error(
        extractIpcErrorMessage(
          error,
          t('settings.mcp.createConfigFailed', 'Failed to create MCP config.')
        )
      )
    }
  }

  return {
    t,
    connectionId,
    configs,
    loading,
    loadConfigs,
    visibleConfigs,
    missingConfigs,
    inspectionUnavailable,
    inspectionUnavailableMessage,
    canCreateStarter,
    createConfirm,
    handleOpen,
    handleCreateStarter
  }
}

export type RepoMcpConfigs = ReturnType<typeof useRepoMcpConfigs>
