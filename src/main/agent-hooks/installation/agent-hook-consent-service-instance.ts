import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentHookConsentDecision } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  AGENT_HOOK_QUESTION_BODY,
  AGENT_HOOK_QUESTION_CHOICES,
  AGENT_HOOK_QUESTION_TITLE,
  type AgentHookOpenQuestion,
  type AgentHookQuestion,
  type AgentHookQuestionChoice
} from '../../../shared/agent-hook-listener/configuration/agent-hook-question'
import type {
  AgentHookAnswerResult,
  ConsentServiceStore,
  createAgentHookConsentService
} from './agent-hook-consent-service'

type HostStore = Pick<ConsentServiceStore, 'getSettings'> & {
  updateSettings?: ConsentServiceStore['updateSettings']
}
type ConsentService = ReturnType<typeof createAgentHookConsentService>

// One per process: the card's answers and a paired client's queue behind each other.
let instance: Promise<ConsentService> | null = null

/** The process's consent service; the first caller's store backs it (a process has one settings store). */
export function loadAgentHookConsentService(
  store: HostStore,
  options: { shouldHydrateShellPath: boolean }
): Promise<ConsentService> {
  instance ??= import('./agent-hook-consent-service').then((module) =>
    module.createAgentHookConsentService(
      {
        getSettings: () => store.getSettings(),
        updateSettings: (updates, settingsOptions) =>
          store.updateSettings?.(updates, settingsOptions)
      },
      options
    )
  )
  return instance
}

/** A paired client's Install/Remove on this host: the card's install, failure rollback and removal. */
export async function decidePairedClientAgentHooks(
  store: HostStore,
  agent: AgentHookTarget,
  decision: AgentHookConsentDecision
): Promise<AgentHookInstallStatus[]> {
  const service = await loadAgentHookConsentService(store, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  return service.decide([agent], decision)
}

/** The question for `agent` on this computer, or none: only a profile that is asked first has one. */
export async function readAgentHookQuestion(
  store: HostStore,
  agent: string
): Promise<AgentHookQuestion> {
  const service = await loadAgentHookConsentService(store, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  const offer = await service.resolveOffer(agent)
  return offer.ask
    ? {
        ask: true,
        agent,
        title: AGENT_HOOK_QUESTION_TITLE,
        body: AGENT_HOOK_QUESTION_BODY,
        configPath: offer.configPath,
        choices: AGENT_HOOK_QUESTION_CHOICES
      }
    : { ask: false }
}

/** The question this host holds for all its agents, or none: only a host that is asked first has one. */
export async function readAgentHookOpenQuestion(
  store: HostStore,
  hostId: string
): Promise<AgentHookOpenQuestion> {
  const service = await loadAgentHookConsentService(store, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  const question = service.openQuestion(hostId)
  return question
    ? {
        open: true,
        ...question,
        title: AGENT_HOOK_QUESTION_TITLE,
        body: AGENT_HOOK_QUESTION_BODY,
        choices: AGENT_HOOK_QUESTION_CHOICES
      }
    : { open: false }
}

/** Applies a terminal answer. Only Install and Install for all write agent files; Not now saves nothing. */
export async function answerAgentHookQuestion(
  store: HostStore,
  agent: AgentHookTarget,
  choice: AgentHookQuestionChoice
): Promise<AgentHookInstallStatus[]> {
  const service = await loadAgentHookConsentService(store, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  // An answer counts only while the question is still open; a stale or replayed one changes nothing.
  return choice === 'not-now' ? [] : ((await service.answerQuestion(choice, agent))?.statuses ?? [])
}

/** An answer to the host's question from its CLI or a connected client; null when this host is not asked. */
export async function answerAgentHookOpenQuestion(
  store: HostStore,
  choice: AgentHookQuestionChoice,
  agent?: AgentHookTarget,
  pinned?: { hostId: string; questionId: string }
): Promise<AgentHookAnswerResult | null> {
  const service = await loadAgentHookConsentService(store, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  return service.answerQuestion(choice, agent, pinned, true)
}
