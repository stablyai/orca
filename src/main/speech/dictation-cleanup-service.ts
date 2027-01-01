import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DICTATION_CLEANUP_TIMEOUT_MS,
  isDictationCleanupOn,
  type DictationCleanupResult
} from '#shared/speech/dictation/dictation-cleanup'
import type { DictationTerm } from '#shared/speech/dictation/dictation-dictionary'
import type { UiLanguage } from '#shared/i18n/ui-language'
import type { VoiceSettings } from '#shared/speech/speech-types'
import { getCommitMessageModel } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../text-generation/execution/commit-message-agent-environment'
import { resolveCommitMessageSettings as resolveTextGenerationParams } from '../text-generation/commit-message-text-generation'
import { generateDictationCleanup } from '../text-generation/requests/dictation-cleanup-generation-request'
import { textGenerationFailureCodeFields } from '#shared/text-generation/text-generation-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { isCloudVoiceBlockedByTeam } from './voice-team-policy'
import {
  cancelLocalGeneration,
  runCancelableLocalGeneration
} from '../text-generation/execution/source-control-generation-lanes'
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

/** Registers cancellation before async vocabulary resolution so early skips prevent launching cleanup. */
export function beginPendingDictationCleanup(requestId: string | undefined): {
  isCanceled: () => boolean
  release: () => void
} {
  if (!requestId) {
    return { isCanceled: () => false, release: () => undefined }
  }
  let canceled = false
  const skip = (): void => {
    canceled = true
  }
  skipsByRequest.set(requestId, skip)
  return {
    isCanceled: () => canceled,
    release: () => {
      if (skipsByRequest.get(requestId) === skip) {
        skipsByRequest.delete(requestId)
      }
    }
  }
}

// One folder for every run, so the agent reads no project and keeps one history bucket, not one per dictation.
const cleanupFolder = (): string => join(tmpdir(), 'orca-dictation-cleanup')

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
  const cwd = cleanupFolder()
  // Cleanups share the folder, so each gets its own cancel lane; a skip or timeout stops only its own agent.
  const laneId = randomUUID()
  const stop = Promise.withResolvers<'timed-out' | 'canceled'>()
  let stopReason: 'timed-out' | 'canceled' | null = null
  const currentStopReason = (): 'timed-out' | 'canceled' | null => stopReason
  const requestStop = (reason: 'timed-out' | 'canceled'): void => {
    if (stopReason !== null) {
      return
    }
    stopReason = reason
    stop.resolve(reason)
    cancelLocalGeneration('dictation-cleanup', cwd, laneId)
  }
  const timer = setTimeout(() => requestStop('timed-out'), DICTATION_CLEANUP_TIMEOUT_MS)
  const skip = (): void => requestStop('canceled')
  if (input.requestId) {
    skipsByRequest.set(input.requestId, skip)
  }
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
      stop.promise,
      prepareLocalCommitMessageAgentEnv(params.agentId, deps.getAgentEnvResolvers())
    ])
    if (typeof prepared === 'string') {
      return { status: prepared }
    }
    const stoppedBeforeFolder = currentStopReason()
    if (stoppedBeforeFolder !== null) {
      return { status: stoppedBeforeFolder }
    }
    if (!prepared.ok) {
      return {
        status: 'failed',
        reason: prepared.error,
        ...textGenerationFailureCodeFields(prepared)
      }
    }
    // Register the cancel lane before mkdir so a skip or timeout lands without launching an agent.
    const run = runCancelableLocalGeneration(
      'dictation-cleanup',
      cwd,
      async (isCanceled) => {
        await mkdir(cwd, { recursive: true })
        if (isCanceled() || currentStopReason() !== null) {
          return null
        }
        const generation = generateDictationCleanup({
          text: input.text,
          voice: settings.voice,
          terms: input.terms,
          params,
          target: { kind: 'local', cwd, laneId, ...(prepared.env ? { env: prepared.env } : {}) },
          shouldExecute: () =>
            !isCanceled() && currentStopReason() === null && !isCloudVoiceBlockedByTeam()
        })
        // Cleanup can return Simplified even when the original transcript was Traditional.
        const converter =
          settings.voice &&
          dictationConverterFor(getCatalogModel(input.modelId || settings.voice.sttModel), {
            ...settings.voice,
            uiLanguage: settings.uiLanguage
          })
        return Promise.all([generation, converter])
      },
      laneId
    )
    const result = await Promise.race([stop.promise, run])
    if (typeof result === 'string') {
      return { status: result }
    }
    const stoppedDuringRun = currentStopReason()
    if (stoppedDuringRun !== null) {
      return { status: stoppedDuringRun }
    }
    if (!Array.isArray(result)) {
      return { status: 'canceled' }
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
    if (input.requestId && skipsByRequest.get(input.requestId) === skip) {
      skipsByRequest.delete(input.requestId)
    }
    if (currentStopReason() !== null) {
      cancelLocalGeneration('dictation-cleanup', cwd, laneId)
    }
  }
}
