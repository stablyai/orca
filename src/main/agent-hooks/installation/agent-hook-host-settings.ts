import type { HookServerStartOptions } from '../server/transport/hook-server-start-options'
import * as hooks from './managed-agent-hook-status-report'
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
      // Keep the guest's legacy policy for other agents without granting Polytoken a user-wide write.
      disabledTuiAgents:
        !pending && isAgentStatusHooksEnabledForAgent(settings, 'polytoken')
          ? settings.disabledTuiAgents
          : [...new Set([...(settings.disabledTuiAgents ?? []), 'polytoken' as const])],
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
  if (!pendingAgentHookBirthProof() && !localHookAdmission(settings)) {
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

export type PtyHookSelection = {
  pendingPlugins?: boolean
  awaitingHookDecision?: boolean
  allowLocalHook?: (agent: TuiAgent) => boolean
  wslClaudePreparation?: Pick<GlobalSettings, 'disabledTuiAgents'>
}

let pluginInstallPending = false

export async function catchUpPlugins(
  files: hooks.PluginFiles | undefined,
  getSettings: () => GlobalSettings | undefined
) {
  // No filter means the profile check ended undecided, so the saved settings apply.
  const allowed = (agent: TuiAgent) => {
    const settings = getSettings()
    return (
      localAgentHookFilter(settings)?.(agent) ??
      (!isHookStartupQuitting() && isAgentStatusHooksEnabledForAgent(settings, agent))
    )
  }
  if (pluginInstallPending || !hooks.pluginAgents.some((a) => files?.[a] && allowed(a))) {
    return
  }
  pluginInstallPending = true
  await new Promise<void>((resolve) => setImmediate(resolve))
  // A terminal published after this pass reads the map needs its own pass.
  pluginInstallPending = false
  const agents = hooks.pluginAgents.filter(allowed)
  if (agents.length) {
    const { installManagedAgentHooks } = await import('./managed-agent-hook-controls')
    await installManagedAgentHooks(getSettings(), {
      agents,
      birthProof: true,
      shouldContinue: allowed
    })
  }
}

/** Whether a terminal opened now must be ready for hooks the user has yet to choose. */
function awaitsHookDecision(settings: HookSettings, held: boolean): boolean {
  if (held) {
    return true
  }
  const admission = localHookAdmission(settings)
  return (
    admission !== undefined &&
    (admission.phase === 'waiting' ||
      admission.autoOff === true ||
      (isAgentStatusHooksEnabled(settings) && admission.selectedHookIds !== undefined))
  )
}

function keepFoundPlugins(
  files: hooks.PluginFiles,
  found: ReadonlySet<TuiAgent>,
  disabled: readonly TuiAgent[] | undefined
): void {
  for (const agent of ['opencode', 'opencode2', 'pi'] as const) {
    if (!found.has(agent) || disabled?.includes(agent)) {
      delete files[agent]
    }
  }
  if (files.opencode) {
    delete files.opencode2
  }
}

/** Offers a started terminal's plugin files for install, once the PATH search says which apply. */
async function publishTerminalPlugins(
  id: string,
  files: hooks.PluginFiles,
  launchSettings: GlobalSettings | undefined,
  getSettings: () => GlobalSettings | undefined
): Promise<void> {
  if (!Object.keys(files).length) {
    return
  }
  hooks.waitingPlugins.set(id, files)
  if (files.probing) {
    // OMP already has an Orca-owned fallback independent of PATH.
    void catchUpPlugins({ omp: files.omp }, getSettings).catch(() => {})
    const found = await files.probing
    if (hooks.waitingPlugins.get(id) !== files) {
      return
    }
    delete files.probing
    keepFoundPlugins(files, found, launchSettings?.disabledTuiAgents)
    if (!Object.keys(files).length) {
      hooks.waitingPlugins.delete(id)
      return
    }
  }
  void catchUpPlugins(files, getSettings).catch(() => {})
}

export function ptyHookSettings(
  getSettings: (() => GlobalSettings | undefined) | undefined,
  isWsl: boolean
) {
  const initial = getSettings?.()
  const settings = agentHookHostSettings(initial, isWsl)
  const held = pendingAgentHookBirthProof() !== null
  const controlled = held || localHookAdmission(initial) !== undefined
  const awaitingHookDecision = !isWsl && awaitsHookDecision(initial, held)
  const track = controlled && !isWsl && !process.argv.includes('--serve')
  // Set only while a spawn is preparing its environment; the spawn publishes once it has an id.
  const preparation = hooks.preparingPlugins.getStore()
  if (preparation && (awaitingHookDecision || track) && getSettings) {
    preparation.publish = (id) =>
      publishTerminalPlugins(id, preparation.files, initial, getSettings)
  }
  const enabled = isAgentStatusHooksEnabled(settings)
  const claudeEnabled = isAgentStatusHooksEnabledForAgent(settings, 'claude')
  return {
    settings,
    pluginFiles: track && getSettings ? preparation?.files : undefined,
    awaitingHookDecision,
    enabled: enabled || awaitingHookDecision,
    claudeEnabled: claudeEnabled || awaitingHookDecision,
    options() {
      const current = controlled ? (getSettings?.() ?? initial) : initial
      const allow = localAgentHookFilter(current)
      return {
        pendingPlugins: !!preparation?.files.probing,
        awaitingHookDecision,
        agentStatusHooksEnabled:
          enabled &&
          (!controlled || isAgentStatusHooksEnabled(agentHookHostSettings(current, isWsl))),
        allowLocalHook: controlled
          ? (agent: TuiAgent) =>
              !held && (agent !== 'claude' || claudeEnabled) && allow?.(agent) !== false
          : undefined,
        wslClaudePreparation:
          isWsl && settings ? { disabledTuiAgents: settings.disabledTuiAgents } : undefined,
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
  const allowLocalHook = localAgentHookFilter(settings)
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
    localAgentHookFilter(settings),
    firstLocalCliHookListener(settings)
  )
}

export async function afterAgentHookDecision(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged' | 'isWritesFrozen'>,
  run: (settings: GlobalSettings) => void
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
    run(store.getSettings())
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
