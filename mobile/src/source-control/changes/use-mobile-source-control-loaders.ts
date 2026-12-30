import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { hashKey, useQueryClient } from '@tanstack/react-query'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { SourceControlReviewBase } from '../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'
import { useShownReviewBase } from '../review/pull-request/use-shown-review-base'
import type { MobileSourceControlSettings } from '../settings/mobile-source-control-settings-operations'
import { useMobileSourceControlSettings } from '../settings/mobile-source-control-settings'
import { useFocusEffect } from 'expo-router'
import type { HostInstance } from 'react-native'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useUserOpenRead } from '../../query/user-open-intent'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { isSyntheticWorkspaceRoute } from '../../session/synthetic-workspace-route'
import { readHostQueryLive, useHostQuery } from '../../query/host-query'
import { hostScreenState } from '../../query/host-query-screen-state'
import {
  gitStatusOpenKey,
  gitStatusQuery,
  publishGitStatusSummary,
  rowsReadAt,
  type GitStatusRead
} from './mobile-git-status-query'
import { useChangesBranchCompare } from './use-changes-branch-compare'
import { hostQueryKey } from '../../query/host-query-key'
import type {
  LoadStatusOptions,
  MobileBranchCompareState,
  ScreenState
} from './mobile-source-control-screen-state'

type Params = {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  statusIdentityKey: string
  worktreeId: string
  setActionError: (message: string | null) => void
  onStatusLoadSuccess?: () => void
}

const NO_INPUT = {}

export type MobileSourceControlLoaders = {
  screenState: ScreenState
  branchCompareState: MobileBranchCompareState
  // Undefined while no compare has named one.
  commitCount: number | undefined
  folderProject: boolean
  mountedRef: MutableRefObject<boolean>
  setRootRef: (node: HostInstance | null) => void
  loadStatus: (options?: LoadStatusOptions) => Promise<boolean>
  // Shown rows are being re-read; feeds the header's refresh line.
  refreshing: boolean
  statusReadAt: number
  rowsReadAt: number | null
  focused: boolean
  settings: MobileSourceControlSettings
  baseReview: SourceControlReviewBase | null
  // Desktop's rebase target; kept apart from the compare so a failed or unsupported compare keeps it.
  rebaseBaseRef: string | null
  markCompareStale: (basesToo?: boolean) => void
}

export function useMobileSourceControlLoaders(params: Params): MobileSourceControlLoaders {
  const {
    hostId,
    client,
    connState,
    statusIdentityKey,
    worktreeId,
    setActionError,
    onStatusLoadSuccess
  } = params
  // Desktop's settings decide the compare base here and the list order and diffs upstream.
  const { settings, reload: reloadSettings } = useMobileSourceControlSettings(
    hostId,
    client,
    connState
  )
  const compareAgainstUpstream = settings.compareAgainstUpstream
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  const statusEnabled = worktreeId !== '' && !isSyntheticWorkspaceRoute(worktreeId)
  const refocusRef = useRef(false)
  // A screen under another one stops observing, so it revalidates when it is back on top rather than while hidden.
  const [focused, setFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      // Coming back retires the last action's error; background reads never clear it, so a newer failure survives them.
      if (refocusRef.current) {
        setActionError(null)
      }
      refocusRef.current = true
      // Review reads and writes this same status entry, so coming back shows what it staged without another read.
      return () => setFocused(false)
    }, [setActionError])
  )
  const statusQuery = useHostQuery(gitStatusQuery, { hostId, client }, target, NO_INPUT, {
    enabled: statusEnabled,
    subscribed: focused
  })
  useUserOpenRead(gitStatusOpenKey(worktreeId), statusEnabled && client !== null)
  // Published as each read is accepted: a summary read answering just after would otherwise look newer.
  useEffect(() => {
    const statusKey = hostQueryKey(hostId, gitStatusQuery.family, target, NO_INPUT)
    const statusHash = hashKey(statusKey)
    const publish = (accepted: boolean) => {
      const state = queryClient.getQueryState<GitStatusRead>(statusKey)
      if (state?.data) {
        void publishGitStatusSummary(
          queryClient,
          hostId,
          target,
          state.data,
          state.dataUpdatedAt,
          accepted
        )
      }
    }
    publish(false)
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'success' &&
        event.query.queryHash === statusHash
      ) {
        publish(true)
      }
    })
  }, [hostId, queryClient, target])
  const mountedRef = useRef(true)
  const setRootRef = useCallback((node: HostInstance | null): void => {
    // Invalidate route-detached RPC writes without waiting for passive cleanup.
    mountedRef.current = node !== null
  }, [])

  const { data: statusRead, error: statusError, isFetching: statusFetching } = statusQuery
  const review = useShownReviewBase(hostId, client, target, statusRead)
  const branch = useChangesBranchCompare({
    hostId,
    client,
    connState,
    target,
    statusRead,
    statusReadAt: statusQuery.dataUpdatedAt,
    statusFetching,
    compareAgainstUpstream,
    review,
    focused,
    statusIdentityKey
  })
  const { markCompareStale } = branch

  const loadStatus = useCallback(
    async (options?: LoadStatusOptions) => {
      if (options?.rereadSettings) {
        reloadSettings()
        markCompareStale(true)
      }
      if (!client || !statusEnabled) {
        return false
      }
      try {
        // A forced read must see what an action just wrote, so it replaces a read already out.
        const read = await readHostQueryLive(
          queryClient,
          gitStatusQuery,
          { hostId, client },
          target,
          NO_INPUT,
          { replace: options?.force === true }
        )
        if (read.kind !== 'ready') {
          return false
        }
        if (options?.clearActionErrorOnSuccess !== false) {
          setActionError(null)
        }
        // Fresh status can invalidate the failed-commit snapshot used by recovery prompts.
        onStatusLoadSuccess?.()
        return true
      } catch {
        return false
      }
    },
    [
      client,
      hostId,
      markCompareStale,
      onStatusLoadSuccess,
      queryClient,
      reloadSettings,
      setActionError,
      statusEnabled,
      target
    ]
  )

  const t = useMobileTranslation()
  const screenState = useMemo((): ScreenState => {
    if (statusRead?.kind === 'ready') {
      return { kind: 'ready', status: statusRead.status }
    }
    if (statusRead?.kind === 'unavailable') {
      return {
        kind: 'unavailable',
        message: t('sourceControl.loaders.needsNewerOrca', 'Source control needs a newer version.')
      }
    }
    // The route's client can trail its state by a frame.
    if (!statusEnabled || (!client && connState === 'connected')) {
      return { kind: 'loading' }
    }
    const empty = client
      ? hostScreenState(
          { data: statusRead, error: statusError, isFetching: statusFetching },
          connState
        )
      : 'empty-connecting'
    if (empty === 'empty-connecting' || empty === 'empty-offline') {
      return {
        kind: 'error',
        message:
          connState === 'connected'
            ? t('common.connectingToHost', 'Connecting to your computer…')
            : t('common.waitingForHost', 'Waiting for your computer…')
      }
    }
    if (empty === 'empty-error') {
      return {
        kind: 'error',
        message:
          statusError?.message ||
          t('sourceControl.loaders.loadFailed', 'Unable to load source control')
      }
    }
    return { kind: 'loading' }
  }, [statusRead, statusError, statusFetching, statusEnabled, client, connState, t])

  return {
    ...branch,
    screenState,
    mountedRef,
    setRootRef,
    loadStatus,
    refreshing: statusQuery.isRefetching,
    statusReadAt: statusQuery.dataUpdatedAt,
    rowsReadAt: rowsReadAt(statusQuery.data, statusQuery.dataUpdatedAt),
    focused,
    settings
  }
}
