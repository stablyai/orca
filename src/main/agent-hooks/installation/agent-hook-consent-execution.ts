import {
  AGENT_HOOK_CONSENT_TARGETS,
  isAgentHookInstallAllowed,
  isAgentHookInstallEnabled,
  parseAgentHookConsent,
  readAgentHookConsent,
  readAgentHookPrompt,
  withAgentHookConsent,
  type AgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookConsentAnswerRequest,
  AgentHookConsentContext,
  AgentHookConsentError,
  AgentHookConsentInstallRow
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
import { detectLocalTuiAgentCliPresence } from './local-agent-cli-presence'
import { installManagedAgentHooks, removeManagedAgentHooks } from './managed-agent-hook-controls'

export type ConsentExecutionDeps = {
  installManaged?: typeof installManagedAgentHooks
  removeManaged?: typeof removeManagedAgentHooks
  detectPresence?: (
    agents: readonly AgentHookConsentTarget[],
    settings: GlobalSettings,
    options?: { shouldHydrateShellPath?: boolean }
  ) => Promise<
    Partial<Record<AgentHookConsentTarget, { state: 'found' | 'not_found' | 'unknown' }>>
  >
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

export function readConsentState(
  s: GlobalSettings,
  generation: number,
  dismissed: ReadonlySet<AgentHookConsentTarget>
) {
  const prompt = readAgentHookPrompt(s)
  const consent = parseAgentHookConsent(s.agentHookConsent)
  const hooksEnabled = isAgentStatusHooksEnabled(s)
  const disabledAgents = AGENT_HOOK_CONSENT_TARGETS.filter(
    (t) => !isTuiAgentEnabled(t, s.disabledTuiAgents)
  )
  const persistedKey = JSON.stringify([
    s.agentHookAdmission ?? null,
    prompt,
    AGENT_HOOK_CONSENT_TARGETS.flatMap((t) => (consent[t] ? [[t, consent[t]]] : []))
  ])
  const launch = AGENT_HOOK_CONSENT_TARGETS.flatMap((t) => {
    const cmd = s.agentCmdOverrides?.[t] ?? null
    const args = s.agentDefaultArgs?.[t] ?? null
    const env = s.agentDefaultEnv?.[t]
    const pairs = env ? Object.entries(env).sort(([a], [b]) => a.localeCompare(b)) : null
    return cmd !== null || args !== null || pairs?.length ? [[t, cmd, args, pairs]] : []
  })
  return {
    persistedKey,
    key: JSON.stringify([
      generation,
      persistedKey,
      hooksEnabled,
      disabledAgents,
      AGENT_HOOK_CONSENT_TARGETS.filter((t) => dismissed.has(t)),
      launch
    ]),
    fields: { prompt, consent, hooksEnabled, disabledAgents, hostKind: 'local' as const }
  }
}

export const listUndecidedEnabledTargets = <T extends AgentHookConsentTarget>(
  s: GlobalSettings,
  targets: readonly T[],
  exclude?: AgentHookConsentTarget
): T[] =>
  targets.filter(
    (t) => t !== exclude && isTuiAgentEnabled(t, s.disabledTuiAgents) && !readAgentHookConsent(s, t)
  )

export const isConsentQuestionOpen = (
  s: GlobalSettings,
  agent: AgentHookConsentTarget,
  dismissed: ReadonlySet<AgentHookConsentTarget>
): boolean =>
  isAgentStatusHooksEnabledForAgent(s, agent) &&
  !readAgentHookPrompt(s) &&
  !readAgentHookConsent(s, agent) &&
  !dismissed.has(agent)

export function planConsentAnswer(
  s: GlobalSettings,
  req: AgentHookConsentAnswerRequest,
  active: boolean,
  dismissed: ReadonlySet<AgentHookConsentTarget>
): { patch: Partial<GlobalSettings> | null } | null {
  const { choice, agent } = req
  if (choice === 'dismiss' || choice === 'dont_ask_again' || choice === 'install_all') {
    return isConsentQuestionOpen(s, agent, dismissed)
      ? {
          patch:
            choice === 'dismiss'
              ? null
              : { agentHookPrompt: choice === 'install_all' ? 'all' : 'never' }
        }
      : null
  }
  if (choice === 'install') {
    const fromSettings = req.context.surface === 'settings'
    if (
      fromSettings
        ? !isAgentStatusHooksEnabledForAgent(s, agent)
        : !isConsentQuestionOpen(s, agent, dismissed)
    ) {
      return null
    }
    return {
      patch:
        fromSettings && isAgentHookInstallAllowed(s, agent, active)
          ? null
          : { agentHookConsent: withAgentHookConsent(s.agentHookConsent, [agent], 'granted') }
    }
  }
  const granted = isAgentHookInstallAllowed(s, agent, active)
  return granted || readAgentHookConsent(s, agent) === 'declined'
    ? {
        patch: granted
          ? { agentHookConsent: withAgentHookConsent(s.agentHookConsent, [agent], 'declined') }
          : null
      }
    : null
}

export async function detectSiblingPresence(
  siblings: readonly AgentHookConsentTarget[],
  s: GlobalSettings,
  deps: ConsentExecutionDeps,
  ctx: AgentHookConsentContext | undefined,
  agent: AgentHookConsentTarget
): Promise<AgentHookConsentTarget[]> {
  try {
    const presence = await (deps.detectPresence ?? detectLocalTuiAgentCliPresence)(siblings, s, {
      shouldHydrateShellPath: false
    })
    return siblings.filter((t) => presence[t]?.state === 'found')
  } catch (error) {
    deps.onError?.('presence', error, ctx, agent)
    return []
  }
}

const projectRow = (s: AgentHookInstallStatus): AgentHookConsentInstallRow => ({
  agent: s.agent,
  state: s.state,
  managedHooksPresent: s.managedHooksPresent,
  configPath: s.configPath ? shortenHomePath(s.configPath) : '',
  ...(s.skipReason ? { skipReason: s.skipReason } : {}),
  ...(s.failureKind ? { failureKind: s.failureKind } : {})
})

export async function executeConsentAction(
  getSettings: () => GlobalSettings,
  req: AgentHookConsentAnswerRequest,
  next: GlobalSettings,
  active: boolean,
  observed: AgentHookConsentTarget | undefined,
  deps: ConsentExecutionDeps
): Promise<AgentHookConsentInstallRow[]> {
  if (req.choice === 'dont_ask_again' || req.choice === 'dismiss') {
    return []
  }
  if (req.choice === 'settings_remove') {
    if (!isAgentHookTarget(req.agent)) {
      return []
    }
    if (req.agent === 'claude') {
      const { getClaudeAgentViewService } =
        await import('../../claude/agent-view/agent-view-service')
      await getClaudeAgentViewService().reconcile(next)
    }
    const remove = deps.removeManaged ?? removeManagedAgentHooks
    return (await remove({ agents: [req.agent], launchSettings: next })).map(projectRow)
  }
  const managed =
    req.choice === 'install_all'
      ? listUndecidedEnabledTargets(next, AGENT_HOOK_TARGETS)
      : isAgentHookTarget(req.agent)
        ? [req.agent]
        : []
  if (managed.length === 0) {
    return []
  }
  const thrown = new Map<AgentHookConsentTarget, unknown>()
  const statuses = await (deps.installManaged ?? installManagedAgentHooks)(next, {
    agents: managed,
    knownPresentAgents: observed && isAgentHookTarget(observed) ? [observed] : undefined,
    userInitiated: true,
    shouldHydrateShellPath: getAppEnvironment().isPackaged(),
    consentActive: active,
    shouldContinue: (target) => isAgentHookInstallEnabled(getSettings(), target, active),
    onInstallError: (target, error) => {
      thrown.set(target, error)
    }
  })
  const rows = statuses.map(projectRow)
  for (const row of rows) {
    deps.onInstallRow?.(row, thrown.get(row.agent), req.context)
  }
  return rows
}
