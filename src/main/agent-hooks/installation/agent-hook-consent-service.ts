import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentHookConsentProfile,
  isAgentHookTarget,
  readAgentHookConsent,
  readAgentHookPrompt,
  withAgentHookConsent,
  withoutAgentHookConsent,
  isAgentHookInstallFailure,
  type AgentHookConsent,
  type AgentHookConsentDecision,
  type AgentHookPrompt
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { MANAGED_AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type {
  AgentHookAnswerOutcome,
  AgentHookQuestionChoice
} from '../../../shared/agent-hook-listener/configuration/agent-hook-question'
import type { AgentHookConsentOffer } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-offer'
import { readManagedAgentHookStatusesOffMain } from './managed-agent-hook-status-reads'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { installManagedAgentHooks, removeManagedAgentHooks } from './managed-agent-hook-controls'

export type ConsentServiceStore = {
  getSettings: () => Partial<
    Pick<
      GlobalSettings,
      | 'agentStatusHooksEnabled'
      | 'agentHookConsent'
      | 'agentHookAdmission'
      | 'agentHookPrompt'
      | 'disabledTuiAgents'
    >
  >
  updateSettings: (
    updates: Partial<GlobalSettings>,
    options?: { notifyListeners?: boolean }
  ) => unknown
}

export type AgentHookAnswerResult = {
  outcome: AgentHookAnswerOutcome
  statuses: AgentHookInstallStatus[]
  /** What the host already holds, when this answer came second. */
  stored?: { prompt: AgentHookPrompt | null; consent: AgentHookConsent }
}

const NO_OFFER: AgentHookConsentOffer = { ask: false, agents: [], configPath: '' }

function shortHomePath(path: string): string {
  if (!isAbsolute(path)) {
    return path
  }
  const homeRelative = relative(homedir(), path)
  return homeRelative &&
    homeRelative !== '..' &&
    !homeRelative.startsWith(`..${sep}`) &&
    !isAbsolute(homeRelative)
    ? `~${sep}${homeRelative}`
    : path
}

export function createAgentHookConsentService(
  store: ConsentServiceStore,
  options: { shouldHydrateShellPath: boolean; active?: boolean }
) {
  const writeConsent = (agentHookConsent: AgentHookConsent): void => {
    store.updateSettings({ agentHookConsent }, { notifyListeners: true })
  }

  /** Whether to ask about `agent`, plus the other undecided agents; the renderer keeps those it detected. */
  async function resolveOffer(agent: string): Promise<AgentHookConsentOffer> {
    const settings = store.getSettings()
    if (
      !isAgentHookConsentProfile(settings, options.active) ||
      !isAgentHookTarget(agent) ||
      !isAgentStatusHooksEnabled(settings) ||
      readAgentHookConsent(settings, agent) !== null
    ) {
      return NO_OFFER
    }
    // Don't ask again never asks; Install for all lets the normal hook setup cover a later agent.
    if (readAgentHookPrompt(settings) !== null) {
      return NO_OFFER
    }
    // Hooks already in the config never answer for the user: an older Orca may have written them.
    // A reader that couldn't answer rejects, so the card's queue retries instead of asking blind.
    const own = await readManagedAgentHookStatusesOffMain([agent], { rejectUnknown: true })
    const current = store.getSettings()
    if (readAgentHookConsent(current, agent) !== null || readAgentHookPrompt(current) !== null) {
      return NO_OFFER
    }
    const others = MANAGED_AGENT_HOOK_TARGETS.filter(
      (target) =>
        target.agent !== agent &&
        readAgentHookConsent(current, target.agent) === null &&
        isTuiAgentEnabled(target.tuiAgent, current.disabledTuiAgents)
    ).map((target) => target.agent)
    const configPath = own[0]?.configPath ?? ''
    return { ask: true, agents: [agent, ...others], configPath: shortHomePath(configPath) }
  }

  /** Granting installs right away and keeps consent only where the install worked; declining removes Orca's hooks. */
  async function applyDecision(
    agents: readonly AgentHookTarget[],
    decision: AgentHookConsentDecision
  ): Promise<AgentHookInstallStatus[]> {
    writeConsent(withAgentHookConsent(store.getSettings().agentHookConsent, agents, decision))
    if (decision === 'declined') {
      // Always attempt removal so a retry after a failed removal still cleans up.
      return await removeManagedAgentHooks({ agents: [...agents] })
    }
    const statuses = await installManagedAgentHooks(store.getSettings(), {
      agents,
      userInitiated: true,
      shouldHydrateShellPath: options.shouldHydrateShellPath,
      onInstallError: recordManagedHookInstallFailure,
      // Live check: the global switch or this consent can change while the install runs.
      shouldContinue: (agent) => isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
    })
    const consent = store.getSettings().agentHookConsent
    const failed = statuses
      .filter(
        (status) => isAgentHookInstallFailure(status) && consent?.[status.agent] === 'granted'
      )
      .map((status) => status.agent)
    if (failed.length > 0) {
      writeConsent(withoutAgentHookConsent(consent, failed))
    }
    const missingPaths = statuses
      .filter((status) => isAgentHookInstallFailure(status) && !status.configPath)
      .map((status) => status.agent)
    const probed =
      missingPaths.length > 0 ? await readManagedAgentHookStatusesOffMain(missingPaths) : []
    const fallbackPaths = new Map(probed.map(({ agent, configPath }) => [agent, configPath]))
    return statuses.map((status) => {
      if (!isAgentHookInstallFailure(status)) {
        return status
      }
      const configPath = status.configPath || fallbackPaths.get(status.agent) || ''
      return { ...status, configPath: shortHomePath(configPath) }
    })
  }

  // Why serialize: a decline must never be overtaken by an install still in flight.
  let queue: Promise<unknown> = Promise.resolve()
  function enqueue(
    apply: () => Promise<AgentHookInstallStatus[]>
  ): Promise<AgentHookInstallStatus[]> {
    const next = queue.then(apply, apply)
    queue = next.catch(() => undefined)
    return next
  }
  const decide = (
    agents: readonly AgentHookTarget[],
    decision: AgentHookConsentDecision
  ): Promise<AgentHookInstallStatus[]> => enqueue(() => applyDecision(agents, decision))

  /** The agents this host still has to ask about; empty for every profile that is not asked first. */
  function openQuestionAgents(): AgentHookTarget[] {
    const settings = store.getSettings()
    if (
      !isAgentHookConsentProfile(settings, options.active) ||
      !isAgentStatusHooksEnabled(settings) ||
      readAgentHookPrompt(settings) !== null
    ) {
      return []
    }
    return MANAGED_AGENT_HOOK_TARGETS.filter(
      (target) =>
        readAgentHookConsent(settings, target.agent) === null &&
        isTuiAgentEnabled(target.tuiAgent, settings.disabledTuiAgents)
    ).map((target) => target.agent)
  }

  /** The open question's id and agents, or null. `hostId` keeps two hosts' ids apart. */
  function openQuestion(hostId: string): { id: string; agents: AgentHookTarget[] } | null {
    const agents = openQuestionAgents()
    if (agents.length === 0) {
      return null
    }
    const digest = createHash('sha256')
      .update(`${hostId}\n${agents.join(',')}`)
      .digest('hex')
    return { id: `hq_${digest.slice(0, 12)}`, agents }
  }

  /**
   * An answer from a terminal or a connected client; null on a profile that is not asked first. Checked
   * in the queue, so of two answers the first wins and the second changes nothing. Without `agent` it
   * answers for every agent asked about. Not now saves nothing, so it never waits behind an install.
   */
  function answerQuestion(
    choice: AgentHookQuestionChoice,
    agent?: AgentHookTarget,
    pinned?: { hostId: string; questionId: string },
    // The host's question takes an answer only for an agent it is asking about.
    onlyAsked = false
  ): Promise<AgentHookAnswerResult | null> {
    const apply = async (): Promise<AgentHookAnswerResult | null> => {
      const settings = store.getSettings()
      if (
        !isAgentHookConsentProfile(settings, options.active) ||
        !isAgentStatusHooksEnabled(settings)
      ) {
        return null
      }
      const asked = openQuestionAgents()
      const closed = !agent
        ? asked.length === 0
        : onlyAsked
          ? !asked.includes(agent)
          : readAgentHookConsent(settings, agent) !== null || readAgentHookPrompt(settings) !== null
      if (closed) {
        const stored = {
          prompt: readAgentHookPrompt(settings),
          consent: settings.agentHookConsent ?? {}
        }
        return { outcome: 'already-answered', statuses: [], stored }
      }
      if (pinned && openQuestion(pinned.hostId)?.id !== pinned.questionId) {
        return { outcome: 'question-changed', statuses: [] }
      }
      if (choice === 'not-now') {
        return { outcome: 'answered', statuses: [] }
      }
      if (choice !== 'install') {
        const prompt = choice === 'install-all' ? 'all' : 'never'
        store.updateSettings({ agentHookPrompt: prompt }, { notifyListeners: true })
      }
      const statuses =
        choice === 'dont-ask-again' ? [] : await applyDecision(agent ? [agent] : asked, 'granted')
      return { outcome: 'answered', statuses }
    }
    if (choice === 'not-now') {
      return apply()
    }
    const next = queue.then(apply, apply)
    queue = next.catch(() => undefined)
    return next
  }

  /** Don't ask again saves the answer and touches no agent file; Install for all also installs `agents`. */
  function decideForAllAgents(
    prompt: AgentHookPrompt,
    agents: readonly AgentHookTarget[]
  ): Promise<AgentHookInstallStatus[]> {
    store.updateSettings({ agentHookPrompt: prompt }, { notifyListeners: true })
    return prompt === 'all' && agents.length > 0 ? decide(agents, 'granted') : Promise.resolve([])
  }

  // Only the agents asked about.
  const statuses = (agents: readonly AgentHookTarget[]): Promise<AgentHookInstallStatus[]> =>
    agents.length === 0 ? Promise.resolve([]) : readManagedAgentHookStatusesOffMain(agents)
  return { resolveOffer, decide, decideForAllAgents, openQuestion, answerQuestion, statuses }
}
