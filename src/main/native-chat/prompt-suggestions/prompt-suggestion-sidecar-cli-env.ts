import { claudeChatSidecar } from '../../claude/structured/launch/claude-chat-account'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  processEnvWithoutAgentSession,
  stripInheritedAgentSessionEnv
} from '../../../shared/agent-launch/startup/parent-agent-session-env'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getCommitMessageAgentSpec } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  getDiscoveredModels,
  readSourceControlAiModelChoiceForHost
} from '../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import { normalizeSourceControlAiSettings } from '../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  HISTORY_CLEAN_SIDECAR_PREDICTORS,
  type PromptSuggestionPredictorConfig
} from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import { applyClaudeLaunchPreparation } from '../../claude-accounts/runtime-auth/environment'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'

export type CandidatePredictor = {
  agentId: TuiAgent
  model?: string
}

export function resolveSidecarCandidates(
  config: PromptSuggestionPredictorConfig | undefined,
  disabledTuiAgents: readonly TuiAgent[] | undefined
): CandidatePredictor[] {
  if (config?.mode === 'agent') {
    if (!isTuiAgentEnabled(config.agentId, disabledTuiAgents)) {
      return []
    }
    return [{ agentId: config.agentId, ...(config.model ? { model: config.model } : {}) }]
  }
  return HISTORY_CLEAN_SIDECAR_PREDICTORS.filter((agentId) =>
    isTuiAgentEnabled(agentId, disabledTuiAgents)
  ).map((agentId) => ({ agentId }))
}

export function resolveSidecarCliModel(
  agentId: TuiAgent,
  explicitModel: string | undefined,
  settings: Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi'>
): string | null {
  if (explicitModel) {
    return explicitModel
  }
  if (agentId === 'claude') {
    return 'haiku'
  }
  const spec = getCommitMessageAgentSpec(agentId)
  if (!spec) {
    return null
  }
  const source = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  const discovered = getDiscoveredModels(
    source,
    settings.commitMessageAi,
    LOCAL_COMMIT_MESSAGE_HOST_KEY,
    agentId
  )
  const saved = readSourceControlAiModelChoiceForHost(
    {
      selectedModelByAgent: source.selectedModelByAgent,
      selectedModelByAgentByHost: source.selectedModelByAgentByHost
    },
    LOCAL_COMMIT_MESSAGE_HOST_KEY,
    agentId
  )
  return (
    saved ?? discovered.find((m) => m.isDefault)?.id ?? discovered[0]?.id ?? spec.defaultModelId
  )
}

export function resolveSidecarLowEffort(agentId: TuiAgent, modelId: string): string | undefined {
  if (agentId === 'claude' || agentId === 'codex') {
    return 'low'
  }
  const model = getCommitMessageAgentSpec(agentId)?.models.find((entry) => entry.id === modelId)
  return (
    model?.thinkingLevels?.find((level) => level.id === 'low')?.id ?? model?.defaultThinkingLevel
  )
}

/** Non-cryptographic digest so cache keys vary with lookup env without retaining secret values. */
export function fingerprintLookupEnv(env: NodeJS.ProcessEnv | undefined): string {
  const entries = Object.entries(env ?? {})
    .filter(
      ([key, value]) => value !== undefined && /^(?:PATH|HOME|USERPROFILE|PATHEXT)$/i.test(key)
    )
    .sort(([a], [b]) => a.localeCompare(b))
  let hash = 0x811c9dc5
  for (const [key, value] of entries) {
    const pair = `${key}=${value}\0`
    for (let i = 0; i < pair.length; i += 1) {
      hash ^= pair.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193)
    }
  }
  return (hash >>> 0).toString(16)
}

async function awaitAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  return signal ? waitForPromiseWithSignal(promise, signal) : promise
}

export async function resolveSidecarHostBaseEnv(
  resolvers: CommitMessageAgentEnvironmentResolvers | undefined,
  wslDistro: string | undefined,
  signal?: AbortSignal
): Promise<Record<string, string> | undefined> {
  if (wslDistro || !resolvers?.resolveBaseEnvironment) {
    return undefined
  }
  try {
    return await awaitAbortable(resolvers.resolveBaseEnvironment(), signal)
  } catch {
    return undefined
  }
}

export async function resolveSidecarCliEnv(
  agentId: TuiAgent,
  hostBase: Record<string, string> | undefined,
  resolvers: CommitMessageAgentEnvironmentResolvers | undefined,
  wslDistro: string | undefined,
  signal?: AbortSignal,
  record?: AgentSessionRecord
): Promise<{ ok: true; env?: NodeJS.ProcessEnv } | { ok: false }> {
  if (!resolvers) {
    return { ok: true }
  }
  const target = wslDistro
    ? ({ runtime: 'wsl', wslDistro } as const)
    : ({ runtime: 'host' } as const)
  const base: Record<string, string> = hostBase
    ? { ...hostBase }
    : Object.fromEntries(
        Object.entries(processEnvWithoutAgentSession()).filter(
          (entry): entry is [string, string] => entry[1] !== undefined
        )
      )
  inheritWindowsDiscoveryPath(hostBase ?? process.env, base)
  stripInheritedAgentSessionEnv(base)
  try {
    if (agentId === 'claude' && record) {
      const chat = await claudeChatSidecar(record, base)
      if (chat) {
        return { ok: true, env: chat.env }
      }
    }
    if (agentId === 'claude' && resolvers.prepareForClaudeLaunch) {
      applyClaudeLaunchPreparation(
        base,
        await awaitAbortable(resolvers.prepareForClaudeLaunch(target), signal)
      )
      return { ok: true, env: base }
    }
    if (agentId === 'codex' && resolvers.prepareForCodexLaunch) {
      const codexHome = await awaitAbortable(
        Promise.resolve(resolvers.prepareForCodexLaunch(target)),
        signal
      )
      const wslHome = codexHome ? parseWslUncPath(codexHome) : null
      const resolved = wslDistro ? wslHome?.linuxPath : !wslHome ? codexHome : null
      if (resolved) {
        base.CODEX_HOME = resolved
      } else {
        if (base.ORCA_CODEX_HOME && base.CODEX_HOME === base.ORCA_CODEX_HOME) {
          delete base.CODEX_HOME
        }
        delete base.ORCA_CODEX_HOME
      }
      return { ok: true, env: base }
    }
  } catch {
    return { ok: false }
  }
  return hostBase ? { ok: true, env: base } : { ok: true }
}
