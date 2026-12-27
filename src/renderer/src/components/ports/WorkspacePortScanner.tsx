import { translate } from '@/i18n/i18n'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from 'react'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import {
  selectWorkspacePortHosts,
  workspacePortScanTargets
} from '@/lib/workspace-ports/workspace-port-hosts'
import {
  isPortScanVisible,
  useVisiblePortScanAdditions
} from '@/lib/workspace-ports/use-quiet-port-scan'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  makeUnavailableScan,
  mergeWorkspacePortScans,
  WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY
} from '@/lib/workspace-ports/workspace-port-scan-refresh'
import {
  WORKSPACE_PORT_SCAN_INTERVAL_MS,
  hasFreshWorkspacePortScan,
  getWorkspacePortScanTargets,
  setWorkspacePortScanTargets,
  startWorkspacePortScan,
  workspacePortScanKeyForTarget
} from '@/lib/workspace-ports/workspace-port-scan-requests'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import {
  reconcileTransientPortScanFailures,
  type PortScanDebounceState
} from '@/lib/workspace-ports/workspace-port-scan-debounce'
import { appStoreActions } from '@/store/actions'

const WORKSPACE_PORT_ADVERTISED_URL_SETTLE_MS = 1_000
type WorkspacePortScannerRefreshOptions = {
  force?: boolean
  activationKeys?: ReadonlySet<string>
  pendingRelayKeys?: Set<string>
  targets?: readonly RuntimeClientTarget[]
}
// Why: keep live ports through one dropped SSH/IPC scan while reachable empty scans clear now.
const WORKSPACE_PORT_SCAN_FAILURE_THRESHOLD = 2
// Why: advertised-URL events come from this app's own processes, whatever server is the default.
const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const LOCAL_ACTIVATION = {
  force: true,
  activationKeys: new Set([workspacePortScanKeyForTarget(LOCAL_TARGET)]),
  targets: [LOCAL_TARGET]
}

export function WorkspacePortScanner({ enabled = true }: { enabled?: boolean }): null {
  const settings = useAppStoreKey('settings')
  const repos = useAppStoreKey('repos')
  const removedIds = useAppStoreKey('removedRuntimeEnvironmentIds')
  const sharedHosts = useSharedBotHosts()
  const relayedHosts = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )
  const activeHost = useAppStoreFields(workspaceOwnerKeys, (state) =>
    state.activeWorktreeId ? getExecutionHostIdForWorktree(state, state.activeWorktreeId) : null
  )
  const workspaceHosts = useAppStoreFields(
    ['repos', 'worktreesByRepo', 'folderWorkspaces', 'projectGroups'],
    useShallow(selectWorkspacePortHosts)
  )
  const hasWorkspaces = workspaceHosts.size > 0
  const previousWorkspaceHosts = useRef<typeof workspaceHosts>(new Set())
  const setWorkspacePortScan = appStoreActions.setWorkspacePortScan
  const setWorkspacePortScanProjection = appStoreActions.setWorkspacePortScanProjection
  const replaceWorkspacePortScans = appStoreActions.replaceWorkspacePortScans
  const previousTargetKeys = useRef(new Set<string>())
  const wasEnabledRef = useRef(false)
  const lastRefreshByKeyRef = useRef(new Map<string, { startedAt: number }>())
  const portScanDebounceRef = useRef<PortScanDebounceState>(new Map())

  const scanTargets = useMemo(
    () =>
      workspacePortScanTargets(
        { repos, settings, removedRuntimeEnvironmentIds: removedIds, sharedHosts, relayedHosts },
        workspaceHosts,
        activeHost
      ),
    [repos, settings, removedIds, workspaceHosts, activeHost, sharedHosts, relayedHosts]
  )
  const scanTargetsSignature = useMemo(
    () => scanTargets.map(workspacePortScanKeyForTarget).sort().join('\n'),
    [scanTargets]
  )
  useLayoutEffect(() => {
    // Clear outstanding polls on the last workspace close, but allow explicit external-port scans.
    if (!hasWorkspaces && wasEnabledRef.current) {
      setWorkspacePortScanTargets([])
    }
    setWorkspacePortScanTargets(enabled ? scanTargets : [])
  }, [enabled, hasWorkspaces, scanTargets])
  useLayoutEffect(() => {
    return () => {
      setWorkspacePortScanTargets([])
      wasEnabledRef.current = false
      previousTargetKeys.current = new Set()
      previousWorkspaceHosts.current = new Set()
    }
  }, [])

  const refresh = useCallback(
    (options: WorkspacePortScannerRefreshOptions = {}) => {
      const allTargets = getWorkspacePortScanTargets()
      if (allTargets.length === 0) {
        portScanDebounceRef.current.clear()
        lastRefreshByKeyRef.current.clear()
        setWorkspacePortScan(null)
        return Promise.resolve()
      }
      const requestedTargets = options.targets ?? allTargets
      if (requestedTargets.length === 0) {
        return Promise.resolve()
      }
      const batch = { startedAt: Date.now() }
      const targets = options.force
        ? requestedTargets
        : requestedTargets.filter((target) => {
            // Keep cadence per host so adding runtimes cannot restart healthy remote scans.
            const key = workspacePortScanKeyForTarget(target)
            const lastStartedAt = lastRefreshByKeyRef.current.get(key)?.startedAt
            return (
              lastStartedAt === undefined ||
              batch.startedAt - lastStartedAt >= WORKSPACE_PORT_SCAN_INTERVAL_MS
            )
          })
      if (targets.length === 0) {
        return Promise.resolve()
      }
      return Promise.all(
        targets.map(async (target) => {
          const key = workspacePortScanKeyForTarget(target)
          const activation = options.activationKeys?.has(key)
          // Activation needs a new observation, but remote scans must never wake idle WSL hosts.
          const mode =
            target.kind === 'local' && activation
              ? 'manual'
              : isPortScanVisible(key)
                ? 'visible'
                : 'poll'
          const request = startWorkspacePortScan(target, {
            mode,
            polling: true,
            remoteActivation: target.kind === 'environment' && activation,
            fresh: options.pendingRelayKeys?.has(key)
          })
          if (!request) {
            return null
          }
          lastRefreshByKeyRef.current.set(key, batch)
          try {
            return { key, request, result: await request.result }
          } catch (error) {
            const message = errorMessage(error)
            return {
              key,
              request,
              result: makeUnavailableScan(
                message ||
                  translate(
                    'auto.components.right.sidebar.PortsPanel.740aca88ab',
                    'Workspace port scan failed.'
                  )
              )
            }
          }
        })
      ).then((results) => {
        // Target changes only invalidate requests for the affected hosts.
        const current = results
          .filter((entry) => entry !== null)
          .filter(
            ({ key, request }) =>
              (hasWorkspaces || isPortScanVisible(key)) &&
              request.isCurrent() &&
              lastRefreshByKeyRef.current.get(key) === batch
          )
        if (current.length > 0) {
          const activeTargetKeys = new Set(
            getWorkspacePortScanTargets().map(workspacePortScanKeyForTarget)
          )
          const publishedScans = useAppStore.getState().workspacePortScansByKey
          const reconciled = reconcileTransientPortScanFailures(
            current,
            publishedScans,
            portScanDebounceRef.current,
            WORKSPACE_PORT_SCAN_FAILURE_THRESHOLD,
            activeTargetKeys
          )
          const scansByKey = Object.fromEntries(
            Object.entries(publishedScans).filter(([key]) => activeTargetKeys.has(key))
          )
          let sourceChanged = Object.keys(scansByKey).length !== Object.keys(publishedScans).length
          for (const { key, result } of reconciled) {
            if (!sourceChanged) {
              sourceChanged = scansByKey[key] !== result
            }
            scansByKey[key] = result
          }
          const merged = mergeWorkspacePortScans(scansByKey)
          const projectionKey =
            activeTargetKeys.size > 1 ? WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY : current[0].key
          if (sourceChanged || useAppStore.getState().workspacePortScan?.key !== projectionKey) {
            // Publish once per poll so large host sets cannot notify every subscriber once per host.
            replaceWorkspacePortScans(
              sourceChanged ? scansByKey : publishedScans,
              merged ? { key: projectionKey, result: merged } : null
            )
          }
          if (options.pendingRelayKeys) {
            for (const { key } of reconciled) {
              options.pendingRelayKeys.delete(key)
            }
          }
        }
      })
    },
    [hasWorkspaces, setWorkspacePortScan, replaceWorkspacePortScans]
  )

  const refreshChanges = useEffectEvent((requested: readonly RuntimeClientTarget[]) => {
    const previous = previousWorkspaceHosts.current
    previousWorkspaceHosts.current = workspaceHosts
    const requestedKeys = new Set(requested.map(workspacePortScanKeyForTarget))
    const activationKeys = new Set<string>()
    // A host and its first workspace can arrive together. Activation wins over a joinable poll.
    const targets = getWorkspacePortScanTargets().filter((target) => {
      const key = workspacePortScanKeyForTarget(target)
      const host = getRuntimeTargetHostId(target)
      const activated = workspaceHosts.has(host) && !previous.has(host)
      if (activated && (target.kind === 'environment' || previous.size > 0)) {
        activationKeys.add(key)
      }
      return activationKeys.has(key) || requestedKeys.has(key)
    })
    if (targets.length) {
      void refresh({ force: true, activationKeys, targets })
    }
  })

  useEffect(() => {
    if (!enabled) {
      wasEnabledRef.current = false
      return
    }
    const wasDisabled = !wasEnabledRef.current
    wasEnabledRef.current = hasWorkspaces
    if (!hasWorkspaces) {
      portScanDebounceRef.current.clear()
      lastRefreshByKeyRef.current.clear()
    }
    const targets = getWorkspacePortScanTargets()
    const targetKeys = new Set(targets.map(workspacePortScanKeyForTarget))
    for (const key of lastRefreshByKeyRef.current.keys()) {
      if (!targetKeys.has(key)) {
        lastRefreshByKeyRef.current.delete(key)
      }
    }
    const publishedScans = useAppStore.getState().workspacePortScansByKey
    const retainedEntries = Object.entries(publishedScans).filter(([key]) => targetKeys.has(key))
    let retainedScans =
      retainedEntries.length === Object.keys(publishedScans).length
        ? publishedScans
        : Object.fromEntries(retainedEntries)
    if (!hasWorkspaces && !wasDisabled) {
      retainedScans = Object.fromEntries(
        retainedEntries.map(([key, scan]) => [
          key,
          { ...scan, ports: scan.ports.filter((port) => port.kind !== 'workspace') }
        ])
      )
    }
    const retainedProjection = mergeWorkspacePortScans(retainedScans)
    const retainedProjectionKey =
      targetKeys.size > 1 ? WORKSPACE_PORT_ALL_HOSTS_SCAN_KEY : Object.keys(retainedScans)[0]
    // Retain unchanged hosts during replacement RPCs; remove departed hosts and synthetic aggregates immediately.
    const nextProjection =
      retainedProjection && retainedProjectionKey
        ? { key: retainedProjectionKey, result: retainedProjection }
        : null
    if (retainedScans === publishedScans) {
      setWorkspacePortScanProjection(nextProjection)
    } else {
      replaceWorkspacePortScans(retainedScans, nextProjection)
    }
    if (!hasWorkspaces) {
      return
    }
    // A skipped scan has no cached rows. Keep hidden additions pending until the next visible run.
    const previousKeys = wasDisabled
      ? new Set<string>()
      : new Set([...previousTargetKeys.current].filter((key) => targetKeys.has(key)))
    previousTargetKeys.current = previousKeys
    const targetsToRefresh = targets.filter(
      (target) => !previousKeys.has(workspacePortScanKeyForTarget(target))
    )
    // Visible changes preserve retained hosts’ cadence; hidden additions get their targeted scan on reveal.
    let shouldRefreshOnlyNewTargets = isWindowVisible() || targetsToRefresh.length > 0

    // Scans may invoke remote IPC/shells; pause without visible UI and refresh immediately on return.
    return installWindowVisibilityInterval({
      run: () => void refresh(),
      runOnVisible: () => {
        previousTargetKeys.current = targetKeys
        refreshChanges(shouldRefreshOnlyNewTargets ? targetsToRefresh : targets)
        shouldRefreshOnlyNewTargets = false
      },
      slowWhileUnfocused: true,
      intervalMs: WORKSPACE_PORT_SCAN_INTERVAL_MS
    })
  }, [
    enabled,
    hasWorkspaces,
    refresh,
    scanTargetsSignature,
    setWorkspacePortScanProjection,
    replaceWorkspacePortScans
  ])

  useVisiblePortScanAdditions(enabled && !hasWorkspaces, scanTargets, relayedHosts, refresh)

  useEffect(() => {
    const previous = previousWorkspaceHosts.current
    if (!enabled || !workspaceHosts.size) {
      previousWorkspaceHosts.current = new Set()
    } else if (!isWindowVisible()) {
      // Keep hidden activations pending until reveal, including a close and reopen.
      previousWorkspaceHosts.current = new Set([...previous].filter((id) => workspaceHosts.has(id)))
    } else if (previous !== workspaceHosts) {
      refreshChanges([])
    }
  }, [enabled, workspaceHosts])

  useEffect(() => {
    if (!enabled) {
      return
    }

    let burstRefresh: Promise<void> | null = null
    let eventSequence = 0
    let disposed = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const clearRetryTimer = (): void => {
      if (!retryTimer) {
        return
      }
      clearTimeout(retryTimer)
      retryTimer = null
    }

    const unsubscribe = window.api.workspacePorts.onAdvertisedUrlChanged((event) => {
      const activation = 'kind' in event
      if (!hasWorkspaces || (activation && burstRefresh)) {
        return
      }
      if (activation) {
        const key = workspacePortScanKeyForTarget(LOCAL_TARGET)
        if (hasFreshWorkspacePortScan(key, useAppStore.getState().workspacePortScansByKey[key])) {
          return
        }
      }
      eventSequence += 1
      const sequence = eventSequence
      clearRetryTimer()
      if (!isWindowVisible()) {
        burstRefresh = null
        return
      }
      // Binding the first PTY replays its buffered banners. They share one leading scan.
      if (burstRefresh == null) {
        burstRefresh = refresh(LOCAL_ACTIVATION)
      }
      void burstRefresh.finally(() => {
        if (disposed || sequence !== eventSequence) {
          return
        }
        if (activation || !isWindowVisible()) {
          burstRefresh = null
          return
        }
        // URL output can precede lsof/netstat visibility; one settled rescan catches that startup race.
        retryTimer = setTimeout(() => {
          retryTimer = null
          burstRefresh = null
          if (disposed || sequence !== eventSequence || !isWindowVisible()) {
            return
          }
          void refresh({ force: true, targets: [LOCAL_TARGET] })
        }, WORKSPACE_PORT_ADVERTISED_URL_SETTLE_MS)
      })
    })

    return () => {
      disposed = true
      clearRetryTimer()
      unsubscribe()
    }
  }, [enabled, hasWorkspaces, refresh])

  return null
}
