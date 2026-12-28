import type { HookServerStartOptions } from '../server/transport/hook-server-start-options'
import type { PaneAgentsPart } from '../../runtime/agent-session/status/pane-agents-part'
import type { TerminalOutputPart } from '../../runtime/terminal/output/terminal-output-part'
import { titleHasAgentName } from '../../../shared/agent-status/title/agent-name-token-match'
import type * as LazyWslHookRelay from '../wsl-relay/lazy-wsl-hook-relay'
import { getPtyIdForPaneKey } from '../../pty/pane/key-state'
import { wslLocalPtyPresence } from '../wsl-relay/wsl-local-pty-presence'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentHookServer } from '../server/agent-hook-server'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings as HookSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { Store } from '../../persistence/loading-store/store'
import {
  isNoticeOnlyAdmission,
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission,
  readAgentHookAdmissionPhase,
  type LocalAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isHookStartupQuitting, pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import { firstLocalCliHookListener } from './first-cli-launch-hook-notice'

/** Only version 3 records govern this computer's hooks; older ones left them on. */
function localHookAdmission(settings: HookSettings): LocalAgentHookAdmission | undefined {
  const admission = settings?.agentHookAdmission
  return admission?.version === 3 ? admission : undefined
}

/** Only automatic desktop holds are local. An explicit off also stops the guest. */
export function agentHookHostSettings<T extends HookSettings>(settings: T, isWsl: boolean): T {
  const admission = localHookAdmission(settings)
  const pending = pendingAgentHookBirthProof()
  if (!settings || (!pending && !admission)) {
    return settings
  }
  if (isWsl) {
    return {
      ...settings,
      agentHookAdmission: undefined,
      agentStatusHooksEnabled:
        pending || admission?.autoOff ? true : settings.agentStatusHooksEnabled
    }
  }
  return pending || admission?.phase === 'waiting'
    ? { ...settings, agentStatusHooksEnabled: false }
    : settings
}

export function agentHookTransportEnabled(
  settings: HookSettings,
  platform = process.platform
): boolean {
  return isAgentStatusHooksEnabled(agentHookHostSettings(settings, platform === 'win32'))
}

/** Saved profiles retain their existing path-specific checks, including legacy refresh. */
export function localAgentHookFilter(
  settings: HookSettings
): ((agent: TuiAgent, paneKey?: string) => boolean) | undefined {
  const admission = localHookAdmission(settings)
  if (
    !pendingAgentHookBirthProof() &&
    (!admission || (isNoticeOnlyAdmission(admission) && isAgentStatusHooksEnabled(settings)))
  ) {
    return undefined
  }
  const local = agentHookHostSettings(settings, false)
  const guest = process.platform === 'win32' ? agentHookHostSettings(settings, true) : undefined
  return (agent, paneKey) => {
    const pty = guest && paneKey ? getPtyIdForPaneKey(paneKey) : undefined
    return isAgentStatusHooksEnabledForAgent(
      pty && wslLocalPtyPresence.has(pty) ? guest : local,
      agent
    )
  }
}

let serverPolicy: { key: string; filter: HookServerStartOptions['allowLocalHook'] } | undefined

// Recording a notice must not restart status tracking for every live pane.
function serverAgentHookFilter(settings: HookSettings): HookServerStartOptions['allowLocalHook'] {
  const admission = readAgentHookAdmission(settings)
  const key = JSON.stringify([
    !!pendingAgentHookBirthProof(),
    !!admission,
    admission?.origin,
    admission?.phase === 'waiting',
    localHookAdmission(settings)?.autoOff,
    admission?.selectedHookIds,
    settings?.agentStatusHooksEnabled,
    settings?.disabledTuiAgents
  ])
  if (serverPolicy?.key !== key) {
    const filter = localAgentHookFilter({
      agentHookAdmission: settings?.agentHookAdmission,
      disabledTuiAgents: settings?.disabledTuiAgents,
      agentStatusHooksEnabled: settings?.agentStatusHooksEnabled
    })
    serverPolicy = { key, filter }
  }
  return serverPolicy.filter
}

export type PtyHookSelection = {
  hookAgent?: TuiAgent
  reuseHook?: (agent: TuiAgent) => boolean
  existingOmpExtension?: string
  existingOpenCodeOverlay?: { agent: 'opencode' | 'opencode2'; source: string; dir: string }
  existingClaudeHookPlugin?: boolean
  existingClaudeAgentView?: { pluginDir: string; configDir: string }
  allowLocalHook?: (agent: TuiAgent) => boolean
}

export function ptyHookSettings(
  getSettings: (() => GlobalSettings | undefined) | undefined,
  isWsl: boolean,
  launchAgent?: TuiAgent,
  pane?: { launchAgent?: TuiAgent; command?: string },
  isCurrent?: () => boolean
) {
  const settings = agentHookHostSettings(getSettings?.(), isWsl)
  const target = launchAgent && normalizeAgentHookWriteTarget(launchAgent)
  const enabled = isAgentStatusHooksEnabled(settings)
  const enabledAtLaunch = !!launchAgent && isAgentStatusHooksEnabledForAgent(settings, launchAgent)
  const enabledNow = (agent: TuiAgent) =>
    isAgentStatusHooksEnabledForAgent(agentHookHostSettings(getSettings?.(), isWsl), agent)
  const bareShell = pane && !pane.launchAgent && !pane.command?.trim()
  // An opaque OpenCode wrapper can use its existing reporter without authorizing installation.
  const openCode =
    pane?.launchAgent === 'opencode' || pane?.launchAgent === 'opencode2'
      ? pane.launchAgent
      : undefined
  const reuseHook = (agent: TuiAgent) =>
    !launchAgent &&
    (bareShell || openCode === agent) &&
    isAgentStatusHooksEnabledForAgent(settings, agent) &&
    enabledNow(agent)
  const allowLocalHook = (agent: TuiAgent) =>
    agent === target && enabledAtLaunch && isCurrent?.() !== false && enabledNow(launchAgent)
  return {
    settings,
    enabled,
    reuseHook,
    get claudeEnabled() {
      return allowLocalHook('claude')
    },
    get prepareCodexHooks() {
      // Disabled Codex homes still need cleanup, but a new grant must wait for the next launch.
      return (
        target === 'codex' && isCurrent?.() !== false && (enabledAtLaunch || !enabledNow('codex'))
      )
    },
    options() {
      const current = agentHookHostSettings(getSettings?.(), isWsl)
      return {
        agentStatusHooksEnabled: enabled && isAgentStatusHooksEnabled(current),
        hookAgent: launchAgent,
        reuseHook,
        allowLocalHook,
        disabledTuiAgents: current?.disabledTuiAgents
      }
    }
  }
}

export function hookServerSettings(
  settings: HookSettings,
  getRuntime: () =>
    | {
        parts: {
          agents: Pick<PaneAgentsPart, 'getPaneTerminalAgent'>
          output: Pick<TerminalOutputPart, 'getTrackedPtyTitle'>
        }
      }
    | null
    | undefined
): HookServerStartOptions {
  const allowLocalHook = serverAgentHookFilter(settings)
  return {
    statusHooksEnabled: agentHookTransportEnabled(settings),
    allowLocalHook,
    firstLocalHook: firstLocalCliHookListener(settings),
    hookPaneAgent: (paneKey) => {
      const ptyId = getPtyIdForPaneKey(paneKey)
      const runtime = getRuntime()
      if (!ptyId || !runtime) {
        return undefined
      }
      const agent = runtime.parts.agents.getPaneTerminalAgent(ptyId)
      if (agent === 'claude' || agent === 'openclaude') {
        return agent
      }
      return titleHasAgentName(runtime.parts.output.getTrackedPtyTitle(ptyId) ?? '', 'openclaude')
        ? 'openclaude'
        : undefined
    }
  }
}

export function applyHookSettings(server: AgentHookServer, settings: HookSettings): void {
  server.setStatusHooksEnabled(
    agentHookTransportEnabled(settings),
    serverAgentHookFilter(settings),
    firstLocalCliHookListener(settings)
  )
}

export async function afterAgentHookDecision(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged' | 'isWritesFrozen'>,
  run: (settings: GlobalSettings, isQuitting: () => boolean) => Promise<void>
): Promise<void> {
  const proof = pendingAgentHookBirthProof()
  if (proof) {
    await proof
  }
  if (
    !isHookStartupQuitting(store) &&
    readAgentHookAdmissionPhase(store.getSettings()) === 'waiting'
  ) {
    await new Promise<void>((resolve) => {
      const unsubscribe = store.onSettingsChanged((updates, current) => {
        if ('agentHookAdmission' in updates && readAgentHookAdmissionPhase(current) !== 'waiting') {
          unsubscribe()
          setImmediate(resolve)
        }
      })
    })
  }
  if (!isHookStartupQuitting(store)) {
    await run(store.getSettings(), () => isHookStartupQuitting(store))
  }
}

export function updateHookTransport(
  server: AgentHookServer,
  relay: Pick<typeof LazyWslHookRelay, 'resumeLoadedWslHookRelays' | 'disposeLoadedWslHookRelays'>,
  updates: Partial<GlobalSettings>,
  settings: GlobalSettings
): void {
  if ('agentHookAdmission' in updates || 'agentStatusHooksEnabled' in updates) {
    applyHookSettings(server, settings)
    if (isAgentStatusHooksEnabled(agentHookHostSettings(settings, true))) {
      relay.resumeLoadedWslHookRelays()
    } else {
      relay.disposeLoadedWslHookRelays({ permanent: false })
    }
  } else if ('disabledTuiAgents' in updates && localHookAdmission(settings)) {
    applyHookSettings(server, settings)
  }
}

export function suppressDeniedDaemonExtensions(
  env: Record<string, string>,
  envToDelete: string[],
  settings: HookSettings
): void {
  const allow = localAgentHookFilter(settings)
  if (!allow) {
    return
  }
  for (const [agent, key] of [
    ['omp', 'ORCA_OMP_STATUS_EXTENSION'],
    ['prime-agent', 'ORCA_PRIME_AGENT_STATUS_EXTENSION']
  ] as const) {
    if (!allow(agent) && !(agent === 'omp' && env[key])) {
      delete env[key]
      envToDelete.push(key)
    }
  }
}
