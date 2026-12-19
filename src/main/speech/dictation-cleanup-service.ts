import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DICTATION_CLEANUP_TIMEOUT_MS,
  isDictationCleanupOn,
  type DictationCleanupResult
} from '../../shared/speech/dictation/dictation-cleanup'
import type { DictationTerm } from '../../shared/speech/dictation/dictation-dictionary'
import {
  createTraditionalChineseRespelling,
  dictationOutputsTraditionalChinese
} from '../../shared/speech/dictation/dictation-text-pipeline'
import { loadTraditionalChineseConverter } from '../../shared/speech/dictation/dictation-traditional-chinese'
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
import { isCloudVoiceBlockedByTeam } from './voice-team-policy'
import { cancelLocalGeneration } from '../text-generation/execution/source-control-generation-lanes'
import { dictationUiLocale } from './dictation-ui-locale'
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

type Respelling = ((text: string) => string) | null

// The agent may answer in Simplified; cleaned text keeps the script, and the user's words, dictation wrote.
// Built from the request's own settings, so a change while the agent runs can't flip it.
async function dictatedScriptRespelling(
  settings: ReturnType<DictationCleanupDeps['getSettings']>,
  terms: readonly DictationTerm[],
  modelId: string | undefined
): Promise<Respelling> {
  const voice = settings.voice && { ...settings.voice, uiLocale: dictationUiLocale(settings) }
  const model = voice && getCatalogModel(modelId || voice.sttModel)
  if (!voice || !dictationOutputsTraditionalChinese(model, voice)) {
    return null
  }
  try {
    const converter = await loadTraditionalChineseConverter()
    return createTraditionalChineseRespelling(model, voice, terms, converter)
  } catch (error) {
    console.warn('[speech] Traditional Chinese conversion unavailable:', error)
    return null
  }
}

/** Runs the user's agent on dictated text, on this computer, in an empty folder of its own. */
export async function cleanUpDictatedText(
  /** `modelId`: the model the text was dictated with, when it isn't the stored one. */
  input: { text: string; terms: readonly DictationTerm[]; requestId?: string; modelId?: string },
  deps: DictationCleanupDeps
): Promise<DictationCleanupResult> {
  const settings = deps.getSettings()
  if (!input.text.trim() || !isDictationCleanupOn(settings) || isCloudVoiceBlockedByTeam()) {
    return { status: 'off' }
  }
  const startedAt = Date.now()
  // Loads while the agent runs.
  const respelling = dictatedScriptRespelling(settings, input.terms, input.modelId)
  const stop = Promise.withResolvers<'timed-out' | 'canceled'>()
  const timer = setTimeout(() => stop.resolve('timed-out'), DICTATION_CLEANUP_TIMEOUT_MS)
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
    const outcome = await Promise.race([generation, stop.promise])
    if (typeof outcome === 'string') {
      stopped = true
      return { status: outcome }
    }
    if (!outcome.success) {
      return outcome.canceled
        ? { status: 'canceled' }
        : { status: 'failed', reason: outcome.error, ...textGenerationFailureCodeFields(outcome) }
    }
    const respell = await Promise.race([respelling, stop.promise])
    if (typeof respell === 'string') {
      return { status: respell }
    }
    return {
      status: 'cleaned',
      text: respell ? respell(outcome.text) : outcome.text,
      agentLabel: outcome.agentLabel ?? params.agentId,
      model:
        (params.agentId !== 'custom' &&
          getCommitMessageModel(params.agentId, params.model)?.label) ||
        params.model,
      elapsedMs: Date.now() - startedAt
    }
  } catch (error) {
    return { status: 'failed', reason: error instanceof Error ? error.message : String(error) }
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
