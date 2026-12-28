import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dictationCleanupTimeoutSeconds,
  isDictationCleanupOn,
  type DictationCleanupResult
} from '../../shared/speech/dictation/dictation-cleanup'
import type { DictationTerm } from '../../shared/speech/dictation/dictation-dictionary'
import type { UiLanguage } from '../../shared/i18n/ui-language'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import { getCommitMessageModel } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../text-generation/execution/commit-message-agent-environment'
import { resolveCommitMessageSettings as resolveTextGenerationParams } from '../text-generation/commit-message-text-generation'
import { generateDictationCleanup } from '../text-generation/requests/dictation-cleanup-generation-request'
import { textGenerationFailureCodeFields } from '../../shared/text-generation/text-generation-failure-copy'
import { errorMessage } from '../../shared/errors/error-message'
import { isCloudVoiceBlockedByTeam } from './voice-team-policy'
import { cancelLocalGeneration } from '../text-generation/execution/source-control-generation-lanes'
import { dictationConverterFor } from './dictation-traditional-chinese'
import { getCatalogModel } from './model-catalog'

export type DictationCleanupDeps = {
  getSettings: () => Parameters<typeof resolveTextGenerationParams>[0] & {
    voice?: VoiceSettings
    uiLanguage?: UiLanguage
  }
  getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
}

const skipsByRequest = new Map<string, () => void>()

export function cancelDictationCleanup(requestId: string): void {
  skipsByRequest.get(requestId)?.()
}

// One folder for every run, so the agent reads no project and keeps one history bucket, not one per dictation.
const cleanupFolder = (): string => join(tmpdir(), 'orca-dictation-cleanup')

/** Runs the user's agent on dictated text, on this computer, in an empty folder of its own. */
export async function cleanUpDictatedText(
  /** `modelId`: the model the text was dictated with, when it isn't the stored one. */
  input: {
    text: string
    terms: readonly DictationTerm[]
    requestId?: string
    modelId?: string
    /** Caps this run below the saved setting, for a paired client that cannot wait the full setting. */
    timeoutSeconds?: number
  },
  deps: DictationCleanupDeps
): Promise<DictationCleanupResult> {
  const settings = deps.getSettings()
  if (!input.text.trim() || !isDictationCleanupOn(settings) || isCloudVoiceBlockedByTeam()) {
    return { status: 'off' }
  }
  const startedAt = Date.now()
  const stop = Promise.withResolvers<'timed-out' | 'canceled'>()
  const configuredSeconds = dictationCleanupTimeoutSeconds(settings.voice)
  const timeoutSeconds =
    input.timeoutSeconds === undefined
      ? configuredSeconds
      : Math.min(configuredSeconds, Math.max(0, input.timeoutSeconds))
  const timer = setTimeout(() => stop.resolve('timed-out'), timeoutSeconds * 1000)
  if (input.requestId) {
    skipsByRequest.set(input.requestId, () => stop.resolve('canceled'))
  }
  let stopped = false
  const cwd = cleanupFolder()
  // Cleanups share the folder, so each gets its own cancel lane; a skip or timeout stops only its own agent.
  const laneId = randomUUID()
  try {
    const resolved = resolveTextGenerationParams(settings, undefined, 'dictationCleanup')
    if (!resolved.ok) {
      return {
        status: 'failed',
        reason: resolved.error,
        ...textGenerationFailureCodeFields(resolved)
      }
    }
    const { params } = resolved
    const prepared = await Promise.race([
      prepareLocalCommitMessageAgentEnv(params.agentId, deps.getAgentEnvResolvers()),
      stop.promise
    ])
    if (typeof prepared === 'string') {
      return { status: prepared }
    }
    if (!prepared.ok) {
      return {
        status: 'failed',
        reason: prepared.error,
        ...textGenerationFailureCodeFields(prepared)
      }
    }
    await mkdir(cwd, { recursive: true })
    const generation = generateDictationCleanup({
      text: input.text,
      voice: settings.voice,
      terms: input.terms,
      params,
      target: { kind: 'local', cwd, laneId, ...(prepared.env ? { env: prepared.env } : {}) },
      shouldExecute: () => !isCloudVoiceBlockedByTeam()
    })
    // Cleanup can return Simplified even when the original transcript was Traditional.
    const converter =
      settings.voice &&
      dictationConverterFor(getCatalogModel(input.modelId || settings.voice.sttModel), {
        ...settings.voice,
        uiLanguage: settings.uiLanguage
      })
    const result = await Promise.race([Promise.all([generation, converter]), stop.promise])
    if (typeof result === 'string') {
      stopped = true
      return { status: result }
    }
    const [outcome, convert] = result
    if (!outcome.success) {
      return outcome.canceled
        ? { status: 'canceled' }
        : { status: 'failed', reason: outcome.error, ...textGenerationFailureCodeFields(outcome) }
    }
    return {
      status: 'cleaned',
      text: convert ? convert(outcome.text) : outcome.text,
      agentLabel: outcome.agentLabel ?? params.agentId,
      model:
        (params.agentId !== 'custom' &&
          getCommitMessageModel(params.agentId, params.model)?.label) ||
        params.model,
      elapsedMs: Date.now() - startedAt
    }
  } catch (error) {
    return { status: 'failed', reason: errorMessage(error) }
  } finally {
    clearTimeout(timer)
    if (input.requestId) {
      skipsByRequest.delete(input.requestId)
    }
    // Stops the agent still running after a timeout or a skip.
    if (stopped) {
      cancelLocalGeneration('dictation-cleanup', cwd, laneId)
    }
  }
}
