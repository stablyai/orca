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
  retainPortScansForTargets,
  publishPolledPortScans
} from '@/lib/workspace-ports/polled-port-scan-publication'
import { useAdvertisedUrlPortScan } from '@/lib/workspace-ports/use-advertised-url-port-scan'
import { makeUnavailableScan } from '@/lib/workspace-ports/workspace-port-scan-refresh'
import {
  WORKSPACE_PORT_SCAN_INTERVAL_MS,
  getWorkspacePortScanTargets,
  setWorkspacePortScanTargets,
  startWorkspacePortScan,
  workspacePortScanKeyForTarget,
  type WorkspacePortScanRequest
} from '@/lib/workspace-ports/workspace-port-scan-requests'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import type {
  KeyedPortScan,
  PortScanDebounceState
} from '@/lib/workspace-ports/workspace-port-scan-debounce'
import { appStoreActions } from '@/store/actions'

type WorkspacePortScannerRefreshOptions = {
  force?: boolean
  activationKeys?: ReadonlySet<string>
  pendingRelayKeys?: Set<string>
  targets?: readonly RuntimeClientTarget[]
}

type HostScanReply = KeyedPortScan & { request: WorkspacePortScanRequest }

async function scanHostPorts(
  target: RuntimeClientTarget,
  { activationKeys, pendingRelayKeys }: WorkspacePortScannerRefreshOptions,
  onStarted: (key: string) => void
): Promise<HostScanReply | null> {
  const key = workspacePortScanKeyForTarget(target)
  const activation = activationKeys?.has(key)
  // Activation needs a new observation, but remote scans must never wake idle WSL hosts.
  const mode =
    target.kind === 'local' && activation ? 'manual' : isPortScanVisible(key) ? 'visible' : 'poll'
  const request = startWorkspacePortScan(target, {
    mode,
    polling: true,
    remoteActivation: target.kind === 'environment' && activation,
    fresh: pendingRelayKeys?.has(key)
  })
  if (!request) {
    return null
  }
  onStarted(key)
  try {
    return { key, request, result: await request.result }
  } catch (error) {
    const reason =
      errorMessage(error) ||
      translate(
        'auto.components.right.sidebar.PortsPanel.740aca88ab',
        'Workspace port scan failed.'
      )
    return { key, request, result: makeUnavailableScan(reason) }
  }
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
        appStoreActions.setWorkspacePortScan(null)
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
      const scans = targets.map((target) =>
        scanHostPorts(target, options, (key) => lastRefreshByKeyRef.current.set(key, batch))
      )
      return Promise.all(scans).then((replies) => {
        // Target changes only invalidate requests for the affected hosts.
        const current = replies
          .filter((reply) => reply !== null)
          .filter(
            ({ key, request }) =>
              (hasWorkspaces || isPortScanVisible(key)) &&
              request.isCurrent() &&
              lastRefreshByKeyRef.current.get(key) === batch
          )
        // A recovering relay stays pending until its scan is published.
        for (const { key } of publishPolledPortScans(current, portScanDebounceRef.current)) {
          options.pendingRelayKeys?.delete(key)
        }
      })
    },
    [hasWorkspaces]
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
    retainPortScansForTargets(targetKeys, { dropWorkspacePorts: !hasWorkspaces && !wasDisabled })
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
  }, [enabled, hasWorkspaces, refresh, scanTargetsSignature])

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

  useAdvertisedUrlPortScan(enabled, hasWorkspaces, refresh)

  return null
}
