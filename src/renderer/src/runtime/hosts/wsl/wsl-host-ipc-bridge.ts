import { selectWslHostsConnect } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import type { WslHostCapability } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { workspaceOwnerHostId } from '../../../lib/workspace/ownership/workspace-row-owner-host'
import type { AppState } from '../../../store/types'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '../../../store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

/**
 * The WSL hosts with visible work: the active workspace's, and those of workspaces focused earlier
 * in this window that still have tabs (their panes stay mounted). Saved tabs alone never count, and
 * a launch boots none: the focused host connects only if its distro already runs.
 */
export function selectWslHostsWithVisibleWork(
  state: AppState,
  focusedThisSession: ReadonlySet<string> = new Set()
): string[] {
  const wslEnvironmentIds = new Set(
    state.runtimeEnvironments
      .filter(isWslHostRuntimeEnvironment)
      .map((environment) => environment.id)
  )
  if (wslEnvironmentIds.size === 0) {
    return []
  }
  const workspaceIds = new Set<string>()
  if (state.activeWorktreeId) {
    workspaceIds.add(state.activeWorktreeId)
  }
  for (const workspaceId of focusedThisSession) {
    if ((state.tabsByWorktree[workspaceId]?.length ?? 0) > 0) {
      workspaceIds.add(workspaceId)
    }
  }
  const visible = new Set<string>()
  for (const workspaceId of workspaceIds) {
    const host = parseExecutionHostId(workspaceOwnerHostId(state, workspaceId))
    if (host?.kind === 'runtime' && wslEnvironmentIds.has(host.environmentId)) {
      visible.add(host.environmentId)
    }
  }
  return [...visible].sort()
}

/** Mirrors WSL host status into the store and tells main which hosts the user has open. */
export function registerWslHostIpcBridge(unsubs: (() => void)[]): void {
  const api = window.api.runtimeEnvironments?.wslHosts
  // An older preload, or a partial test bridge, lacks the WSL host namespace.
  if (typeof api?.onStatusChanged !== 'function') {
    return
  }
  let capabilityRevision = 0
  let pendingStatuses: Set<string> | undefined
  const applyCapability = ({
    serverFiles,
    acceptsNewWork,
    autoMovesBridgeProjects,
    bridgeOffline
  }: WslHostCapability): void => {
    appStoreActions.setWslHostServerFiles(serverFiles)
    appStoreActions.setWslHostsAcceptNewWork(acceptsNewWork !== false)
    appStoreActions.setWslMoveAutoMovesBridgeProjects(autoMovesBridgeProjects === true)
    appStoreActions.setWslBridgeOffline(bridgeOffline === true)
  }
  const readCapability = (): void => {
    if (typeof api.getCapability !== 'function') {
      return
    }
    const revision = ++capabilityRevision
    void api
      .getCapability()
      .then((capability) => {
        if (revision === capabilityRevision) {
          applyCapability(capability)
        }
      })
      .catch((error) => console.error('Failed to read WSL host capability:', error))
  }
  if (typeof api.onCapabilityChanged === 'function') {
    unsubs.push(
      api.onCapabilityChanged((capability) => {
        capabilityRevision++
        applyCapability(capability)
      })
    )
  }
  unsubs.push(
    api.onStatusChanged((status) => {
      pendingStatuses?.add(status.environmentId)
      appStoreActions.applyWslHostStatus(status)
    }),
    () => {
      capabilityRevision++
      pendingStatuses = undefined
    }
  )
  const readStatuses = async (): Promise<void> => {
    // A push supersedes only its own host. A new read supersedes the entire previous read.
    const pushed = new Set<string>()
    pendingStatuses = pushed
    try {
      const statuses = await api.getStatuses()
      if (pendingStatuses !== pushed) {
        return
      }
      for (const status of statuses) {
        if (!pushed.has(status.environmentId)) {
          appStoreActions.applyWslHostStatus(status)
        }
      }
    } catch (error) {
      console.error('Failed to read WSL host statuses:', error)
    } finally {
      if (pendingStatuses === pushed) {
        pendingStatuses = undefined
      }
    }
  }
  readCapability()
  void readStatuses()
  let listed = useAppStore.getState().runtimeEnvironments
  unsubs.push(
    subscribeAppStoreKeys(['runtimeEnvironments'], () => {
      const { runtimeEnvironments, wslHostStatuses } = useAppStore.getState()
      const before = listed
      listed = runtimeEnvironments
      // A host back in the list lost its status with its entry, and main publishes only changes.
      const returned = runtimeEnvironments.some(
        (host) =>
          isWslHostRuntimeEnvironment(host) &&
          !wslHostStatuses[host.id] &&
          !before.some(({ id }) => id === host.id)
      )
      if (returned) {
        void readStatuses()
      }
    })
  )

  let reported = ''
  let inputs: readonly unknown[] = []
  let focusEntry = ''
  let focusedHost: string | undefined
  let openWorkspace = useAppStore.getState().activeWorktreeId
  // Whatever is open before the bridge starts was restored.
  let openedByOrca = true
  const focusedThisSession = new Set<string>()
  const reportFocus = (): void => {
    if (typeof api.focusHost === 'function') {
      const environmentId = focusedHost ?? null
      void api.focusHost({ environmentId, automatic: openedByOrca }).catch((error) => {
        console.error('Failed to report the focused WSL host:', error)
      })
    }
  }
  const report = (state: AppState): void => {
    if (state.activeWorktreeId !== openWorkspace) {
      openWorkspace = state.activeWorktreeId
      openedByOrca = isAutomaticWorkspaceOpen()
    }
    if (!selectWslHostsConnect(state)) {
      // With no host to serve, focus is not an act on one; turning WSL hosts on re-reports.
      inputs = []
      focusEntry = ''
      focusedHost = undefined
      return
    }
    // Why: this runs on every store write; only these inputs can change the answer.
    const next = [
      state.activeWorktreeId,
      state.tabsByWorktree,
      state.runtimeEnvironments,
      state.repos,
      selectFolderWorkspaces(state),
      state.projectGroups
    ]
    if (next.every((value, index) => value === inputs[index])) {
      return
    }
    inputs = next
    if (state.activeWorktreeId) {
      focusedThisSession.add(state.activeWorktreeId)
    }
    focusedHost = selectWslHostsWithVisibleWork(state)[0]
    const entry = focusedHost ? `${state.activeWorktreeId}\0${focusedHost}` : ''
    // A switch or launch restore onto a WSL host: main connects a running distro, never boots one.
    if (entry !== focusEntry) {
      focusEntry = entry
      reportFocus()
    }
    const environmentIds = selectWslHostsWithVisibleWork(state, focusedThisSession)
    const key = environmentIds.join('\n')
    if (key === reported) {
      return
    }
    reported = key
    void api.setVisibleWork({ environmentIds }).catch((error) => {
      console.error('Failed to report open WSL host work:', error)
    })
  }
  const onReady = window.api.agentStatus?.onBackendReady
  if (onReady) {
    unsubs.push(
      onReady(() => {
        appStoreActions.forgetWslHostStatuses(Object.keys(useAppStore.getState().wslHostStatuses))
        readCapability()
        inputs = []
        reported = ''
        report(useAppStore.getState())
        void readStatuses()
      })
    )
  }
  report(useAppStore.getState())
  unsubs.push(
    useAppStore.subscribe(report),
    // Picking the workspace Orca restored changes no store field, so the store never tells of it.
    onWorkspaceActivation((workspaceKey) => {
      if (openedByOrca && workspaceKey === openWorkspace && !isAutomaticWorkspaceOpen()) {
        openedByOrca = false
        if (focusedHost) {
          reportFocus()
        }
      }
    })
  )
}
