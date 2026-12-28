import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import {
  WSL_REFRESH_INSTALLED_PLUGIN_METHOD,
  type WslReusablePlugin
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { WslRelayDistroState } from './wsl-hook-relay-state'
import type { WslHookRelayManagerDeps } from './wsl-hook-relay-deps'
import type { AgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { AGENT_HOOK_INSTALL_PLUGINS_METHOD } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { selectOpenCodePluginSources } from '../installation/opencode-plugin-settings'
import type { ManagedHookDetectionSettings } from '../installation/managed-hook-detection-commands'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { errorMessage } from '../../../shared/errors/error-message'

type GuestPluginInstallDeps = {
  pluginSources: WslHookRelayManagerDeps['pluginSources']
  managedHookSettings?: () => ManagedHookDetectionSettings
  warn: (message: string) => void
}

/** Only none invalidates cached overlay paths; unavailable preserves them across old guests and teardown. */
export type GuestOverlayResult =
  | {
      kind: 'dir'
      dir?: string
      dir2?: string
      piDir?: string
      ompDir?: string
      claudeDir?: string
      claudeConfig?: string
    }
  | { kind: 'none' }
  | { kind: 'unavailable' }

export async function requestGuestOpenCodeOverlayDir(
  mux: SshChannelMultiplexer,
  deps: GuestPluginInstallDeps,
  distro: string,
  agent: AgentHookWriteTarget
): Promise<GuestOverlayResult> {
  try {
    const sources = selectOpenCodePluginSources(
      deps.pluginSources(agent),
      deps.managedHookSettings?.() ?? null
    )
    const res = await mux.request(AGENT_HOOK_INSTALL_PLUGINS_METHOD, {
      ...(agent === 'claude' && { claudeAgentViewSource: sources.claudeAgentViewSource }),
      opencodePluginSource: agent === 'opencode' ? sources.opencodePluginSource : '',
      opencode2PluginSource: agent === 'opencode2' ? sources.opencode2PluginSource : '',
      opencodeStartupPromptSource:
        agent === 'opencode' || agent === 'opencode2' ? sources.opencodeStartupPromptSource : '',
      ...(agent === 'pi' && { launchKind: agent, piExtensionSource: sources.piExtensionSource }),
      ...(agent === 'omp' && { launchKind: agent, ompExtensionSource: sources.ompExtensionSource })
    })
    const overlayDirs: Record<string, unknown> =
      isPlainRecord(res) && isPlainRecord(res.overlayDirs) ? res.overlayDirs : {}
    const dir = overlayDirs.opencode
    const dir2 = overlayDirs.opencode2
    const piDir = overlayDirs.pi
    const ompDir = overlayDirs.omp
    const opencodeDir = typeof dir === 'string' && dir.length > 0 ? dir : undefined
    const opencode2Dir = typeof dir2 === 'string' && dir2.length > 0 ? dir2 : undefined
    const guestPiDir = typeof piDir === 'string' && piDir.length > 0 ? piDir : undefined
    const guestOmpDir = typeof ompDir === 'string' && ompDir.length > 0 ? ompDir : undefined
    const claudeDir =
      typeof overlayDirs.claudeAgentView === 'string' && overlayDirs.claudeAgentView.startsWith('/')
        ? overlayDirs.claudeAgentView
        : undefined
    const claudeConfig =
      typeof overlayDirs.claudeConfig === 'string' && overlayDirs.claudeConfig.startsWith('/')
        ? overlayDirs.claudeConfig
        : undefined
    return opencodeDir || opencode2Dir || guestPiDir || guestOmpDir || claudeDir
      ? {
          kind: 'dir',
          ...(claudeDir && claudeConfig ? { claudeDir, claudeConfig } : {}),
          ...(opencodeDir ? { dir: opencodeDir } : {}),
          ...(opencode2Dir ? { dir2: opencode2Dir } : {}),
          ...(guestPiDir ? { piDir: guestPiDir } : {}),
          ...(guestOmpDir ? { ompDir: guestOmpDir } : {})
        }
      : { kind: 'none' }
  } catch (err) {
    // Older guests lack the handler (-32601); connection loss and disposal are routine teardown.
    const code = isPlainRecord(err) ? err.code : undefined
    if (code === -32601 || code === 'CONNECTION_LOST' || code === 'DISPOSED' || mux.isDisposed()) {
      return { kind: 'unavailable' }
    }
    deps.warn(`[agent-hooks] WSL installPlugins for '${distro}' failed: ${errorMessage(err)}`)
    return { kind: 'unavailable' }
  }
}

// Only the guest can confirm that its previously reported files are still present and unmodified.
export async function restoreInstalledGuestPlugin({
  mux,
  deps,
  state,
  instanceKey,
  home,
  agent,
  report,
  allowed
}: {
  mux: SshChannelMultiplexer
  deps: GuestPluginInstallDeps
  state: WslRelayDistroState
  instanceKey: string
  home: string
  agent: WslReusablePlugin
  report: unknown
  allowed: () => boolean
}): Promise<void> {
  if (typeof report !== 'string' || !/^[a-f0-9]{64}$/.test(report) || !allowed()) {
    return
  }
  const sources = deps.pluginSources(agent)
  const source =
    agent === 'omp'
      ? sources.ompExtensionSource
      : agent === 'opencode'
        ? sources.opencodePluginSource
        : sources.opencode2PluginSource
  if (!source || !allowed()) {
    return
  }
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const outdated = report !== digest(source)
  // The guest can check its config mirror without receiving another copy of a current plugin.
  if (agent !== 'omp' || outdated) {
    const refreshed = await mux
      .request(
        WSL_REFRESH_INSTALLED_PLUGIN_METHOD,
        { agent, previous: report, ...(outdated && { source }) },
        { timeoutMs: 250 }
      )
      .catch(() => false)
    if (refreshed !== true || !allowed()) {
      return
    }
  }
  if (agent === 'omp') {
    state.ompStatusExtension = posix.join(home, '.omp/agent/extensions/orca-agent-status.ts')
  } else {
    const dir = posix.join(
      home,
      '.orca-relay',
      `${agent}-overlays`,
      digest(instanceKey).slice(0, 32)
    )
    if (agent === 'opencode') {
      state.opencodeOverlayDir = dir
    } else {
      state.opencode2OverlayDir = dir
    }
  }
}
