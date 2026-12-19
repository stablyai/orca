import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  canonicalExecutionHostId,
  getExecutionHostLabel,
  isLocalExecutionHost,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../shared/execution-host/host-setting-overrides'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  configureCollapsedTrayProjects,
  readCollapsedTrayProjectKeys
} from './tray-agent-panel-collapsed'
import { TrayAgentPanelSource, type TrayAgentPanelRuntime } from './tray-agent-panel-source'
import { TrayAgentPanelRemoteRows } from './tray-agent-panel-remote-rows'
import { createRuntimeEnvironmentMobileRelayHosts } from '../ipc/runtime-environments/mobile-relay/runtime-environment-mobile-relay-hosts'
import { configureTrayAgentPanel } from './tray-agent-panel-window'
import { trayAgentPanelSettingOn } from './tray-agent-panel-setting'
import { applyWindowsTrayAgentPanelSetting } from './system-tray'

type HostLabelStore = {
  getSettings: () => Pick<GlobalSettings, 'hostSettingOverrides'>
  getSshTarget: (id: string) => { label: string } | undefined
}

export type TrayAgentPanelStartupDeps = {
  nativeSettings: NativeSettingsProjection
  getSshTarget: HostLabelStore['getSshTarget']
}

/** The name the sidebar shows for a remote host; null for this machine. A rename wins over `fallback`. */
export function trayAgentPanelHostLabel(
  hostId: string | null,
  store: HostLabelStore,
  fallback?: string
): string | null {
  if (!hostId || isLocalExecutionHost(hostId)) {
    return null
  }
  const id = canonicalExecutionHostId(hostId)
  if (!id) {
    return null
  }
  const override = getHostDisplayLabelOverrides(store.getSettings()).get(id)
  if (override) {
    return override
  }
  if (fallback) {
    return fallback
  }
  const parsed = parseExecutionHostId(id)
  if (parsed?.kind === 'ssh') {
    return store.getSshTarget(parsed.targetId)?.label ?? parsed.targetId
  }
  return getExecutionHostLabel(id)
}

/** Starts unread tracking with the runtime so finishes seen before the first open still list. */
export function startTrayAgentPanelSource(
  runtime: TrayAgentPanelRuntime,
  { nativeSettings, getSshTarget }: TrayAgentPanelStartupDeps
): () => void {
  const store: HostLabelStore = { getSettings: () => nativeSettings.getSettings(), getSshTarget }
  configureCollapsedTrayProjects(nativeSettings)
  const source = new TrayAgentPanelSource({
    runtime,
    // Its own hosts object: the launch's copy is not reachable from here, and the transports are shared.
    remote: new TrayAgentPanelRemoteRows(createRuntimeEnvironmentMobileRelayHosts),
    hooks: agentHookServer,
    readCollapsedProjectKeys: readCollapsedTrayProjectKeys,
    hostLabel: (hostId, fallback) => trayAgentPanelHostLabel(hostId, store, fallback)
  })
  source.start()
  configureTrayAgentPanel({
    source,
    isEnabled: () => trayAgentPanelSettingOn(process.platform, nativeSettings.getSettings())
  })
  // A Windows icon created before this point was wired as click-to-open; no-op without one.
  applyWindowsTrayAgentPanelSetting()
  return () => {
    configureTrayAgentPanel({ source: null })
    configureCollapsedTrayProjects(null)
    source.dispose()
  }
}
