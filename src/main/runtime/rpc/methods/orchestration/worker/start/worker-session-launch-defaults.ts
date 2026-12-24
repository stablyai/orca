import type { AgentLaunchPreferences } from '../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import { checkAgentLaunchModelPreferences } from '../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { yieldAgentChoicesToArgs } from '../../../../../../../shared/agent-launch/choices/agent-choice-layers'
import {
  resolveStartupShell,
  tokenizeStartupCommand
} from '../../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'

import { snapshotCoordinatorChatPermission } from './worker-chat-permission'
import type { WorkerStartInput } from './worker-start-input'

export type WorkerSessionLaunchDefaults = {
  agent: string
  preferences: AgentLaunchPreferences
}

export async function snapshotWorkerDefaults(
  params: WorkerStartInput,
  caller: OrchestrationEntryCaller | undefined,
  followUp: boolean
) {
  // A permission switch during preflight must not change the choice this start inherits.
  const parentPermission =
    params.on || params.terminal ? undefined : snapshotCoordinatorChatPermission(caller)
  const parentLaunchDefaults =
    params.on ||
    params.terminal ||
    params.retryOf ||
    followUp ||
    params.model !== undefined ||
    params.effort !== undefined
      ? undefined
      : await snapshotWorkerSessionLaunchDefaults(caller, params.agent)
  return { parentPermission, parentLaunchDefaults }
}

async function snapshotWorkerSessionLaunchDefaults(
  caller: OrchestrationEntryCaller | undefined,
  requestedAgent: string | undefined
): Promise<WorkerSessionLaunchDefaults | undefined> {
  const session = sessionCallerOf(caller)
  const host = session && getStructuredAgentSessionHost()
  if (!session || !host) {
    return undefined
  }
  const record = host.deps.store.getRecord(session.sessionId)
  if (!record || record.provider !== requestedAgent) {
    return undefined
  }
  const agent = record.provider
  try {
    const { current } = await host.readOptions(session.sessionId)
    if (host.deps.store.getRecord(session.sessionId)?.provider !== agent) {
      return undefined
    }
    const accepted = (key: 'model' | 'effort') =>
      current.confirmed?.includes(key) || current.acceptedInputSources?.[key] !== undefined
    const model = !current.fallbackModel && accepted('model') ? current.model : undefined
    if (!model?.trim()) {
      return undefined
    }
    const effort = accepted('effort') ? current.effort : undefined
    return {
      agent,
      preferences: { model, ...(effort ? { effort } : {}) }
    }
  } catch {
    // An unavailable caller observation must not replace the target's configured defaults.
    return undefined
  }
}

export function workerSessionLaunchPreferences(
  defaults: WorkerSessionLaunchDefaults | undefined,
  agent: TuiAgent,
  mode: 'structured' | 'terminal',
  opts?: {
    openCodeModelLaunchSupported?: boolean
    commandOverride?: string
    platform?: NodeJS.Platform
  }
): AgentLaunchPreferences | undefined {
  if (!defaults || defaults.agent !== agent) {
    return undefined
  }
  if (mode === 'structured') {
    return defaults.preferences
  }
  let candidate: AgentLaunchPreferences = defaults.preferences
  const rawOverride = opts?.commandOverride?.trim()
  if (rawOverride) {
    const shell = resolveStartupShell(opts?.platform ?? process.platform, undefined)
    const overrideTokens = tokenizeStartupCommand(rawOverride, shell)
    if (!overrideTokens.ok) {
      return undefined
    }
    const yielded = yieldAgentChoicesToArgs(agent, candidate, overrideTokens.tokens)
    if (!yielded.model) {
      return undefined
    }
    candidate = { model: yielded.model, ...(yielded.effort ? { effort: yielded.effort } : {}) }
  }
  const checked = checkAgentLaunchModelPreferences({
    agent,
    ...candidate,
    openCodeModelLaunchSupported: opts?.openCodeModelLaunchSupported,
    surface: 'terminal'
  })
  if ('preferences' in checked) {
    return checked.preferences
  }
  const modelOnly = checkAgentLaunchModelPreferences({
    agent,
    model: candidate.model,
    openCodeModelLaunchSupported: opts?.openCodeModelLaunchSupported,
    surface: 'terminal'
  })
  return 'refusal' in modelOnly ? undefined : modelOnly.preferences
}
