import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { planAgentBinary } from '#shared/agent-launch/startup/agent-command-plan'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { mergeCommandEnvironment } from '#shared/shell/launch/command-environment'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { getCommitMessageAgentSpec } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import {
  buildSidecarPromptSuggestionTaskPrompt,
  PROMPT_SUGGESTION_SYSTEM_INSTRUCTION
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-prompt'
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
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import type { StructuredAgentSessionAdapter } from '../agent-session-wire/providers/structured-agent-session-adapter'
import {
  fingerprintLookupEnv,
  resolveSidecarCliEnv,
  resolveSidecarHostBaseEnv
} from './prompt-suggestion-sidecar-cli-env'

import { startPredictionAttempt } from './prediction-report'
import type { CandidatePredictor } from './prediction-route'

const MISSING_BINARY_TTL_MS = 60_000
const missingBinaryCache = new Map<string, number>()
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
  candidate: CandidatePredictor
  settings: AcpHostBackendSettings & Partial<Pick<GlobalSettings, 'disabledTuiAgents'>>
  generateNativeText?: StructuredAgentSessionAdapter['generateText']
  agentEnvResolvers?: CommitMessageAgentEnvironmentResolvers
  signal?: AbortSignal
  shouldExecute?: () => boolean
}

export async function runSidecarPromptSuggestion(
  input: SidecarPromptSuggestionRunInput
): Promise<CandidateResult> {
  if (input.signal?.aborted || input.shouldExecute?.() === false) {
    return { kind: 'cancelled' }
  }
  return runSingleCandidate(
    input.candidate,
    buildSidecarPromptSuggestionTaskPrompt(input.conversationStateXml),
    input
  )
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
  return host
}

async function runSingleCandidate(
  candidate: CandidatePredictor,
  fullPrompt: string,
  input: SidecarPromptSuggestionRunInput
): Promise<CandidateResult> {
  const { agentId } = candidate
  const isCancelled = (): boolean =>
    Boolean(input.signal?.aborted) || input.shouldExecute?.() === false

  if (agentId === 'antigravity' || agentId === 'grok') {
    if (!input.generateNativeText || input.record.location.wslDistro) {
      return { kind: 'unavailable' }
    }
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
    startPredictionAttempt()
    const output = await input
      .generateNativeText({
        agent: agentId,
        accountHome: predictorHome,
        prompt: fullPrompt,
        purpose: 'prompt-suggestion',
        model: candidate.model,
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

  if (!wslDistro && input.agentEnvResolvers?.resolveBaseEnvironment && !hostBase) {
    return { kind: 'failed' }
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

  const model = candidate.model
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
  const isClaude = agentId === 'claude'
  // Run outside the repo checkout on both native and WSL hosts so the sidecar CLI never loads project rules or MCP configs.
  const targetCwd = wslDistro ? '/tmp' : tmpdir()
  const laneId = `prompt-suggestion:${input.record.sessionId}:${randomUUID()}`
  const cancelOnAbort = (): void => {
    cancelLocalGeneration('prompt-suggestion', targetCwd, laneId)
  }
  input.signal?.addEventListener('abort', cancelOnAbort, { once: true })
  try {
    startPredictionAttempt()
    const result = await runGenerationRequest({
      params: {
        agentId,
        model,
        thinkingLevel: 'low',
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
