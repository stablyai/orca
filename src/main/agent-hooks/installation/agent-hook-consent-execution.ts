import {
  AGENT_HOOK_CONSENT_TARGETS,
  PLUGIN_AGENT_HOOK_CONSENT_TARGETS,
  isAgentHookInstallAllowed,
  isAgentHookInstallEnabled,
  isPluginAgentHookConsentTarget,
  parseAgentHookConsent,
  readAgentHookConsent,
  readAgentHookPrompt,
  withAgentHookConsent,
  type AgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isChoiceAllowedForConsentSurface,
  type AgentHookConsentAnswerRequest,
  type AgentHookConsentContext,
  type AgentHookConsentError,
  type AgentHookConsentInstallRow,
  type AgentHookConsentSnapshot
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import {
  AGENT_HOOK_TARGETS,
  isAgentHookTarget,
  type AgentHookInstallStatus
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { shortenHomePath } from './agent-hook-consent-offer'
import { installPluginAgentHooks } from './agent-hook-consent-plugins'
import type { detectLocalTuiAgentCliPresence } from './local-agent-cli-presence'
import { installManagedAgentHooks, removeManagedAgentHooks } from './managed-agent-hook-controls'

export type ConsentExecutionDeps = {
  shouldHydrateShellPath?: boolean
  installManaged?: typeof installManagedAgentHooks
  removeManaged?: typeof removeManagedAgentHooks
  installPlugins?: typeof installPluginAgentHooks
  detectPresence?: typeof detectLocalTuiAgentCliPresence
  settleClaudeAgentView?: (settings: GlobalSettings) => Promise<void>
  onInstallRow?: (
    row: AgentHookConsentInstallRow,
    err: unknown,
    ctx: AgentHookConsentContext
  ) => void
  onError?: (
    stage: AgentHookConsentError['stage'],
    err: unknown,
    ctx?: AgentHookConsentContext,
    agent?: AgentHookConsentTarget
  ) => void
}

export const isConsentAnswerAllowed = (req: AgentHookConsentAnswerRequest): boolean =>
  isChoiceAllowedForConsentSurface(req.choice, req.context.surface) &&
  !(req.choice === 'settings_remove' && isPluginAgentHookConsentTarget(req.agent))

export const consentError = (
  stage: AgentHookConsentError['stage'],
  code: AgentHookConsentError['code']
) => ({ status: 'error' as const, error: { stage, code } })

export function persistedConsentKey(settings: GlobalSettings): string {
  const consent = parseAgentHookConsent(settings.agentHookConsent)
  const entries = AGENT_HOOK_CONSENT_TARGETS.flatMap((t) => (consent[t] ? [[t, consent[t]]] : []))
  return JSON.stringify([
    settings.agentHookAdmission ?? null,
    readAgentHookPrompt(settings),
    entries
  ])
}

export function consentSnapshotKey(
  settings: GlobalSettings,
  generation: number,
  dismissed: ReadonlySet<AgentHookConsentTarget>
): { key: string; disabledAgents: AgentHookConsentTarget[] } {
  const disabledAgents = AGENT_HOOK_CONSENT_TARGETS.filter(
    (t) => !isTuiAgentEnabled(t, settings.disabledTuiAgents)
  )
  const dismissedList = AGENT_HOOK_CONSENT_TARGETS.filter((t) => dismissed.has(t))
  return {
    disabledAgents,
    key: JSON.stringify([
      generation,
      persistedConsentKey(settings),
      isAgentStatusHooksEnabled(settings),
      disabledAgents,
      dismissedList
    ])
  }
}

export function buildConsentSnapshot(
  settings: GlobalSettings,
  revision: string,
  disabledAgents: AgentHookConsentTarget[]
): AgentHookConsentSnapshot {
  return {
    revision,
    prompt: readAgentHookPrompt(settings),
    consent: parseAgentHookConsent(settings.agentHookConsent),
    hooksEnabled: isAgentStatusHooksEnabled(settings),
    disabledAgents,
    hostKind: 'local'
  }
}

export function listUndecidedEnabledTargets(
  settings: GlobalSettings,
  targets: readonly AgentHookConsentTarget[] = AGENT_HOOK_CONSENT_TARGETS,
  exclude?: AgentHookConsentTarget
): AgentHookConsentTarget[] {
  return targets.filter(
    (t) =>
      t !== exclude &&
      isTuiAgentEnabled(t, settings.disabledTuiAgents) &&
      !readAgentHookConsent(settings, t)
  )
}

export function isConsentQuestionOpen(
  settings: GlobalSettings,
  agent: AgentHookConsentTarget,
  dismissed: ReadonlySet<AgentHookConsentTarget>
): boolean {
  return (
    isAgentStatusHooksEnabledForAgent(settings, agent) &&
    !readAgentHookPrompt(settings) &&
    !readAgentHookConsent(settings, agent) &&
    !dismissed.has(agent)
  )
}

export function planConsentAnswer(
  cur: GlobalSettings,
  req: AgentHookConsentAnswerRequest,
  active: boolean,
  dismissed: ReadonlySet<AgentHookConsentTarget>,
  failedRemoves: ReadonlySet<AgentHookConsentTarget>
): { patch: Partial<GlobalSettings> | null; ok: (live: GlobalSettings) => boolean } | null {
  const { choice, agent } = req
  const open = (s: GlobalSettings) => isConsentQuestionOpen(s, agent, dismissed)
  if (choice === 'dont_ask_again' || choice === 'install_all') {
    const prompt = choice === 'install_all' ? ('all' as const) : ('never' as const)
    return open(cur) ? { patch: { agentHookPrompt: prompt }, ok: open } : null
  }
  if (choice === 'install') {
    const fromSettings = req.context.surface === 'settings'
    if (fromSettings ? !isAgentStatusHooksEnabledForAgent(cur, agent) : !open(cur)) {
      return null
    }
    const allowed = fromSettings && isAgentHookInstallAllowed(cur, agent, active)
    const ok = fromSettings
      ? (s: GlobalSettings) =>
          isAgentStatusHooksEnabledForAgent(s, agent) &&
          isAgentHookInstallAllowed(s, agent, active) === allowed
      : open
    return {
      patch: allowed
        ? null
        : { agentHookConsent: withAgentHookConsent(cur.agentHookConsent, [agent], 'granted') },
      ok
    }
  }
  const granted = isAgentHookInstallAllowed(cur, agent, active)
  if (!granted && !(readAgentHookConsent(cur, agent) === 'declined' && failedRemoves.has(agent))) {
    return null
  }
  const ok = granted
    ? (s: GlobalSettings) => isAgentHookInstallAllowed(s, agent, active)
    : (s: GlobalSettings) => readAgentHookConsent(s, agent) === 'declined'
  return {
    patch: granted
      ? { agentHookConsent: withAgentHookConsent(cur.agentHookConsent, [agent], 'declined') }
      : null,
    ok
  }
}

const projectRow = (status: AgentHookInstallStatus): AgentHookConsentInstallRow => ({
  agent: status.agent,
  state: status.state,
  managedHooksPresent: status.managedHooksPresent,
  configPath: status.configPath ? shortenHomePath(status.configPath) : '',
  ...(status.skipReason ? { skipReason: status.skipReason } : {}),
  ...(status.failureKind ? { failureKind: status.failureKind } : {})
})

export async function executeConsentInstall(
  getSettings: () => GlobalSettings,
  req: AgentHookConsentAnswerRequest,
  next: GlobalSettings,
  all: boolean,
  active: boolean,
  deps: ConsentExecutionDeps
): Promise<AgentHookConsentInstallRow[]> {
  const pick = <T extends AgentHookConsentTarget>(list: readonly T[]) =>
    list.filter(
      (t) => isTuiAgentEnabled(t, next.disabledTuiAgents) && !readAgentHookConsent(next, t)
    )
  const managed = all ? pick(AGENT_HOOK_TARGETS) : isAgentHookTarget(req.agent) ? [req.agent] : []
  const plugins = all
    ? pick(PLUGIN_AGENT_HOOK_CONSENT_TARGETS)
    : isPluginAgentHookConsentTarget(req.agent)
      ? [req.agent]
      : []
  const observed = req.context.surface !== 'settings'
  const hydrate = deps.shouldHydrateShellPath ?? getAppEnvironment().isPackaged()
  const thrown = new Map<AgentHookConsentTarget, unknown>()
  const shouldContinue = (target: AgentHookConsentTarget) =>
    isAgentHookInstallEnabled(getSettings(), target, active)
  const onInstallError = (target: AgentHookConsentTarget, error: unknown) => {
    thrown.set(target, error)
  }

  const rows: AgentHookConsentInstallRow[] = []
  if (managed.length > 0) {
    const statuses = await (deps.installManaged ?? installManagedAgentHooks)(next, {
      agents: managed,
      knownPresentAgents: observed && isAgentHookTarget(req.agent) ? [req.agent] : undefined,
      userInitiated: true,
      shouldHydrateShellPath: hydrate,
      consentActive: active,
      shouldContinue,
      onInstallError
    })
    rows.push(...statuses.map(projectRow))
  }
  if (plugins.length > 0) {
    const pluginRows = await (deps.installPlugins ?? installPluginAgentHooks)(next, {
      agents: plugins,
      knownPresentAgents:
        observed && isPluginAgentHookConsentTarget(req.agent) ? [req.agent] : undefined,
      shouldHydrateShellPath: hydrate,
      consentActive: active,
      shouldContinue,
      detectPresence: deps.detectPresence,
      onInstallError
    })
    rows.push(...pluginRows)
  }
  for (const row of rows) {
    deps.onInstallRow?.(row, thrown.get(row.agent), req.context)
  }
  return rows
}

export async function executeConsentRemoval(
  agent: AgentHookConsentTarget,
  next: GlobalSettings,
  _active: boolean,
  deps: ConsentExecutionDeps
): Promise<AgentHookConsentInstallRow[]> {
  if (!isAgentHookTarget(agent)) {
    return []
  }
  if (agent === 'claude') {
    const settle =
      deps.settleClaudeAgentView ??
      (async (settings: GlobalSettings) => {
        const { getClaudeAgentViewService } =
          await import('../../claude/agent-view/agent-view-service')
        await getClaudeAgentViewService().reconcile(settings)
      })
    await settle(next)
  }
  const statuses = await (deps.removeManaged ?? removeManagedAgentHooks)({
    agents: [agent],
    launchSettings: next
  })
  return statuses.map(projectRow)
}
