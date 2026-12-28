import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { planAgentBinary } from '../../../shared/agent-launch/startup/agent-command-plan'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { mergeCommandEnvironment } from '../../../shared/shell/launch/command-environment'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { getCommitMessageAgentSpec } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import type { PromptSuggestionPredictorConfig } from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import {
  buildSidecarPromptSuggestionTaskPrompt,
  PROMPT_SUGGESTION_SYSTEM_INSTRUCTION,
  sanitizeSidecarPromptSuggestion
} from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-prompt'
import { runGenerationRequest } from '../../text-generation/agent-generation-request'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { managedGenerationBinary } from '../../text-generation/execution/managed-generation-binary'
import {
  findSourceControlAgentBinary,
  spawnSourceControlAgent
} from '../../text-generation/execution/source-control-agent-launch'
import { cancelLocalGeneration } from '../../text-generation/execution/source-control-generation-lanes'
import type { AcpHostBackendSettings } from '../../acp/launch/acp-launch-contract'
import { selectAcpHostAccountHome } from '../../acp/launch/acp-launch-command'
import { acpLaunchSpecFor } from '../../acp/launch/acp-launch-registry'
import type { StructuredAgentSessionAdapter } from '../agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  fingerprintLookupEnv,
  resolveSidecarCandidates,
  resolveSidecarCliEnv,
  resolveSidecarCliModel,
  resolveSidecarHostBaseEnv,
  resolveSidecarLowEffort,
  type CandidatePredictor
} from './prompt-suggestion-sidecar-cli-env'

const MISSING_BINARY_TTL_MS = 60_000
const AUTO_FAILURE_THRESHOLD = 2
const AUTO_FAILURE_COOLDOWN_MS = 2 * 60_000

const missingBinaryCache = new Map<string, number>()
const autoPredictorBreakers = new Map<string, { failures: number; openUntil: number }>()

type CandidateResult =
  | { kind: 'ok'; output: string }
  | { kind: 'unavailable' }
  | { kind: 'failed' }
  | { kind: 'cancelled' }

export type SidecarPromptSuggestionRunInput = {
  record: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'accountHome' | 'location'>
  cwd: string
  stateDirectory?: string
  conversationStateXml: string
  lastUserPrompt: string
  predictor?: PromptSuggestionPredictorConfig
  settings: AcpHostBackendSettings &
    Partial<Pick<GlobalSettings, 'disabledTuiAgents' | 'sourceControlAi' | 'commitMessageAi'>>
  generateNativeText?: StructuredAgentSessionAdapter['generateText']
  agentEnvResolvers?: CommitMessageAgentEnvironmentResolvers
  logger?: StructuredAgentSessionLogger
  signal?: AbortSignal
  shouldExecute?: () => boolean
}

export async function runSidecarPromptSuggestion(
  input: SidecarPromptSuggestionRunInput
): Promise<string | null> {
  const isAuto = input.predictor?.mode !== 'agent'
  const candidates = resolveSidecarCandidates(input.predictor, input.settings.disabledTuiAgents)
  if (!isAuto && candidates.length === 0 && input.predictor?.mode === 'agent') {
    input.logger?.warn('Configured sidecar prompt suggestion predictor is disabled', {
      scope: 'prompt-suggestion-sidecar',
      sessionId: input.record.sessionId,
      agentId: input.predictor.agentId
    })
    return null
  }
  const fullPrompt = buildSidecarPromptSuggestionTaskPrompt(input.conversationStateXml)
  const hostTag = input.record.location.wslDistro ?? 'local'

  for (const candidate of candidates) {
    if (input.signal?.aborted || input.shouldExecute?.() === false) {
      return null
    }
    const breakerKey = `${hostTag}:${candidate.agentId}`
    if (isAuto) {
      const breaker = autoPredictorBreakers.get(breakerKey)
      if (breaker && breaker.openUntil > Date.now()) {
        continue
      }
    }
    const outcome = await runSingleCandidate(candidate, fullPrompt, input)
    if (outcome.kind === 'cancelled') {
      return null
    }
    if (outcome.kind === 'unavailable') {
      if (!isAuto) {
        input.logger?.warn('Configured sidecar prompt suggestion predictor is unavailable', {
          scope: 'prompt-suggestion-sidecar',
          sessionId: input.record.sessionId,
          agentId: candidate.agentId
        })
      }
      continue
    }
    if (outcome.kind === 'failed') {
      if (isAuto && !input.signal?.aborted && input.shouldExecute?.() !== false) {
        const now = Date.now()
        const prev = autoPredictorBreakers.get(breakerKey)
        const failures =
          prev && prev.openUntil > 0 && prev.openUntil <= now ? 1 : (prev?.failures ?? 0) + 1
        autoPredictorBreakers.set(breakerKey, {
          failures,
          openUntil: failures >= AUTO_FAILURE_THRESHOLD ? now + AUTO_FAILURE_COOLDOWN_MS : 0
        })
      }
      continue
    }
    autoPredictorBreakers.delete(breakerKey)
    return sanitizeSidecarPromptSuggestion(outcome.output, { lastUserPrompt: input.lastUserPrompt })
  }
  return null
}

async function resolveNativeSidecarAccountHome(
  agentId: 'antigravity' | 'grok',
  input: SidecarPromptSuggestionRunInput
) {
  if (input.record.provider === agentId) {
    return input.record.accountHome
  }
  const spec = input.stateDirectory ? acpLaunchSpecFor(agentId) : null
  if (!spec || !input.stateDirectory) {
    return null
  }
  if (!spec.hostBackend) {
    return spec.account.resolve({ launchEnv: process.env, stateDirectory: input.stateDirectory })
  }
  const env = overlayEnvironmentVariables(
    process.env,
    input.settings.agentDefaultEnv?.[agentId],
    process.platform
  )
  const hostEnv = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  const host = await selectAcpHostAccountHome(
    spec,
    hostEnv,
    input.stateDirectory,
    input.settings
  ).catch(() => null)
  return host ?? spec.account.resolve({ launchEnv: hostEnv, stateDirectory: input.stateDirectory })
}

async function runSingleCandidate(
  candidate: CandidatePredictor,
  fullPrompt: string,
  input: SidecarPromptSuggestionRunInput
): Promise<CandidateResult> {
  const { agentId } = candidate
  const isCancelled = (): boolean =>
    Boolean(input.signal?.aborted) || input.shouldExecute?.() === false

  if ((agentId === 'antigravity' || agentId === 'grok') && input.generateNativeText) {
    const accountResolve = resolveNativeSidecarAccountHome(agentId, input)
    const predictorHome = await (
      input.signal ? waitForPromiseWithSignal(accountResolve, input.signal) : accountResolve
    ).catch(() => null)
    if (isCancelled()) {
      return { kind: 'cancelled' }
    }
    if (!predictorHome) {
      return { kind: 'unavailable' }
    }
    const output = await input
      .generateNativeText({
        agent: agentId,
        accountHome: predictorHome,
        prompt: fullPrompt,
        purpose: 'prompt-suggestion',
        ...(candidate.model ? { model: candidate.model } : {}),
        signal: input.signal,
        shouldExecute: input.shouldExecute
      })
      .catch(() => null)
    if (isCancelled()) {
      return { kind: 'cancelled' }
    }
    return output === null ? { kind: 'failed' } : { kind: 'ok', output }
  }

  const spec = getCommitMessageAgentSpec(agentId)
  if (!spec) {
    return { kind: 'unavailable' }
  }
  const binaryOverride = input.settings.agentCmdOverrides?.[agentId]?.trim() || undefined
  const wslDistro = input.record.location.wslDistro || undefined
  const hostBase = await resolveSidecarHostBaseEnv(input.agentEnvResolvers, wslDistro, input.signal)
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }

  if (!wslDistro) {
    const planned = planAgentBinary(
      spec.binary,
      binaryOverride,
      process.platform === 'win32' ? 'literal' : 'escape'
    )
    if (!planned.ok) {
      return { kind: 'unavailable' }
    }
    const baseEnv = hostBase ?? process.env
    const lookupEnv = mergeCommandEnvironment(baseEnv, planned.env, process.platform) ?? baseEnv
    if (lookupEnv !== baseEnv) {
      inheritWindowsDiscoveryPath(baseEnv, lookupEnv)
    }
    const cacheKey = `${agentId}\0${planned.binary}\0${fingerprintLookupEnv(lookupEnv)}`
    const missingUntil = missingBinaryCache.get(cacheKey)
    if (missingUntil && missingUntil > Date.now()) {
      return { kind: 'unavailable' }
    }
    const found =
      (await findSourceControlAgentBinary({
        binary: planned.binary,
        cwd: input.cwd,
        env: lookupEnv,
        useCwdForNative: false,
        signal: input.signal
      }).catch(() => null)) ??
      (!binaryOverride
        ? await managedGenerationBinary(
            agentId,
            { binary: planned.binary, ...(planned.env ? { env: planned.env } : {}) },
            { kind: 'local', cwd: tmpdir(), ...(hostBase ? { env: hostBase } : {}) },
            false,
            input.signal
          ).catch(() => null)
        : null)
    if (isCancelled()) {
      return { kind: 'cancelled' }
    }
    if (!found) {
      missingBinaryCache.set(cacheKey, Date.now() + MISSING_BINARY_TTL_MS)
      return { kind: 'unavailable' }
    }
    missingBinaryCache.delete(cacheKey)
  }

  const model = resolveSidecarCliModel(agentId, candidate.model, input.settings)
  if (!model) {
    return { kind: 'unavailable' }
  }
  const preparedEnv = await resolveSidecarCliEnv(
    agentId,
    hostBase,
    input.agentEnvResolvers,
    wslDistro,
    input.signal
  )
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }
  if (!preparedEnv.ok) {
    return { kind: 'failed' }
  }
  const thinkingLevel = resolveSidecarLowEffort(agentId, model)
  const isClaude = agentId === 'claude'
  // Run outside the repo checkout on both native and WSL hosts so the sidecar CLI never loads project rules or MCP configs.
  const targetCwd = wslDistro ? '/tmp' : tmpdir()
  const laneId = `prompt-suggestion:${input.record.sessionId}:${randomUUID()}`
  const cancelOnAbort = (): void => {
    cancelLocalGeneration('prompt-suggestion', targetCwd, laneId)
  }
  input.signal?.addEventListener('abort', cancelOnAbort, { once: true })
  try {
    const result = await runGenerationRequest({
      params: {
        agentId,
        model,
        ...(thinkingLevel ? { thinkingLevel } : {}),
        ...(binaryOverride ? { agentCommandOverride: binaryOverride } : {})
      },
      prompt: isClaude
        ? `${input.conversationStateXml}\n\nPredicted next user message:`
        : fullPrompt,
      ...(isClaude ? { systemPrompt: PROMPT_SUGGESTION_SYSTEM_INSTRUCTION } : {}),
      target: {
        kind: 'local',
        cwd: targetCwd,
        ...(preparedEnv.env ? { env: preparedEnv.env } : {}),
        ...(wslDistro ? { wslDistro } : {}),
        laneId
      },
      operation: 'prompt-suggestion',
      spawnAgent: spawnSourceControlAgent,
      shouldExecute: () => !isCancelled()
    })
    if (isCancelled()) {
      return { kind: 'cancelled' }
    }
    if (!result.success) {
      return result.canceled ? { kind: 'cancelled' } : { kind: 'failed' }
    }
    return { kind: 'ok', output: result.rawOutput }
  } finally {
    input.signal?.removeEventListener('abort', cancelOnAbort)
  }
}
