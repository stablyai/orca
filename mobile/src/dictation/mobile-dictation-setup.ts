import {
  DICTATION_SESSION_LOST_MESSAGE,
  hostDictationErrorMessage
} from '../../../src/shared/speech/dictation/host-dictation-error-messages'
import { translate, type Translate } from '../i18n/mobile-i18n'
import { MOBILE_DICTATION_CONNECTION_SLOW_ERROR_MESSAGE } from './recording/mobile-dictation-pending-audio-budget'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import { LogicalClientCutoverError } from '../transport/connection/logical-client-cutover-error'
import {
  dictationConfigWrite,
  dictationModelDelete,
  dictationModelDownload,
  dictationSetupRead
} from './mobile-dictation-operations'
import { phoneSpeechLocale } from '../platform/speech/on-device-speech-locale'
import type { MobileSpeechModelReply, MobileSpeechSetupReply } from './dictation-reply-schema'

// Expose the reader’s salvaged shape; guarded members need not satisfy the host’s full setup type.
export type MobileSpeechSetup = MobileSpeechSetupReply
export type MobileSpeechModel = MobileSpeechModelReply

// Map setup errors to the setup sheet instead of leaving the mic entry point at a toast.
const SETUP_REQUIRED_CODES = new Set(['voice_dictation_disabled', 'voice_model_not_selected'])

// Older runtimes predate models.list; show upgrade guidance. Keep the raw refusal because guidance needs both code and message.
function isLegacyDesktopSpeechSetupReply(reply: RpcResponse): boolean {
  if (reply.ok) {
    return false
  }
  const message = reply.error?.message ?? ''
  return (
    message.includes('speech.models.list') &&
    (reply.error?.code === 'method_not_found' ||
      message.includes('not available to mobile clients'))
  )
}

// Headless servers lacked speech from 1.4.229 until #31174; name the required fix.
function speechlessServerMessage(t: Translate): string {
  return t(
    'dictation.setup.serverUpdateRequired',
    'Update Orca on this server to use voice dictation.'
  )
}

export function isSpeechlessServerError(message: string): boolean {
  return message.startsWith('speech_unavailable')
}

/** A dictation refusal only a newer Orca on the computer, or the server it reaches, fixes. */
export function isDictationHostUpdateRefusal(message: string): boolean {
  return isSpeechlessServerError(message) || message === 'dictation_already_active'
}

/** A setup read only a newer Orca on the computer, or on the server it reaches, can answer. Its
 *  message is the old sentence, for a screen that doesn't show the shared update notice. */
export class DictationHostUpdateError extends Error {}

/** Translates host speech catalog error tokens into localized guidance; other messages pass through. */
export function dictationSetupErrorMessage(message: string, t: Translate): string {
  switch (message) {
    case 'voice_model_in_use':
      return t(
        'dictation.setup.modelInUse',
        'This speech model is busy. Wait a moment and try again.'
      )
    case 'voice_model_not_downloadable':
      return t('dictation.setup.modelNotDownloadable', 'This speech model cannot be downloaded.')
    case 'voice_model_unknown':
      return t('dictation.setup.modelUnknown', 'This speech model is no longer available.')
    case 'voice_model_not_deletable':
      return t('dictation.setup.modelNotDeletable', 'This speech model cannot be deleted.')
    case 'voice_model_delete_failed':
      return t('dictation.setup.deleteFailed', 'Failed to delete model')
    case 'voice_dictation_unavailable':
      return t('dictation.setup.dictationUnavailable', 'Voice dictation is unavailable right now.')
    default:
      return hostDictationErrorMessage(message) ?? message
  }
}

/**
 * Why dictation failed, in words. `hostUpdate` is the shared update line for the computer or server
 * this screen is on ("Needs a newer Orca on …"); refusals an update fixes say it, or their old
 * sentence where the caller can't name it.
 */
export function dictationFailureMessage(
  message: string,
  t: Translate,
  hostUpdate?: string
): string {
  if (isSpeechlessServerError(message)) {
    return hostUpdate ?? speechlessServerMessage(t)
  }
  if (message === 'dictation_already_active' && hostUpdate) {
    // Only an older computer refuses a second device; another device is dictating there now.
    return t(
      'dictation.setup.inUseNeedsUpdate',
      'Dictation is already in use on another device. {{update}} to dictate from both.',
      { update: hostUpdate }
    )
  }
  if (message === MOBILE_DICTATION_CONNECTION_SLOW_ERROR_MESSAGE) {
    return t(
      'dictation.setup.connectionTooSlow',
      'Connection is too slow for voice dictation. Try again when the connection improves.'
    )
  }
  const fallback = hostDictationErrorMessage(message)
  if (fallback === undefined) {
    return dictationSetupErrorMessage(message, t)
  }
  switch (message) {
    case 'dictation_already_active':
      return t('dictation.setup.alreadyActive', fallback)
    case 'dictation_session_limit':
      return t('dictation.setup.sessionLimit', fallback)
    case 'dictation_model_busy':
      return t('dictation.setup.modelBusy', fallback)
    case 'dictation_requires_mobile_client':
      return t('dictation.setup.repairRequired', fallback)
    case 'dictation_owner_mismatch':
    case 'dictation_stream_not_started':
    case 'dictation_stream_closing':
      return dictationSessionLostMessage(t)
    default:
      return fallback
  }
}

export function dictationSessionLostMessage(t: Translate): string {
  return t('dictation.setup.sessionLost', DICTATION_SESSION_LOST_MESSAGE)
}

export function dictationSessionErrorMessage(
  kind:
    | 'permission-denied'
    | 'unavailable'
    | 'recording-failed'
    | 'no-speech'
    | 'interrupted'
    | 'input-closed'
): string {
  switch (kind) {
    case 'permission-denied':
      return translate(
        'hooks.useMobileDictation.microphonePermissionDenied',
        'Microphone permission denied'
      )
    case 'unavailable':
      return translate(
        'hooks.useMobileDictation.microphoneInitFailed',
        'Failed to initialize microphone'
      )
    case 'recording-failed':
      return translate(
        'hooks.dictationDesktopStart.recordingFailed',
        'Failed to start microphone recording'
      )
    case 'no-speech':
      return translate('hooks.useMobileDictation.noSpeech', 'No speech detected.')
    case 'interrupted':
      return translate(
        'hooks.useMobileDictation.microphoneInterrupted',
        'Voice dictation stopped because the microphone was interrupted. Try again.'
      )
    case 'input-closed':
      return translate(
        'hooks.useMobileDictation.inputClosed',
        'Voice dictation stopped because this session is no longer accepting input. Try again.'
      )
  }
}

function isSpeechlessServerReply(reply: RpcResponse): boolean {
  return !reply.ok && isSpeechlessServerError(reply.error?.message ?? '')
}

export function isDictationSetupRequiredError(message: string): boolean {
  return SETUP_REQUIRED_CODES.has(message) || message.startsWith('voice_model_not_ready:')
}

/** `worktreeId` asks for that repo's dictionary terms too. */
export async function fetchDictationSetup(
  client: UnvalidatedRpcRequestPort,
  worktreeId?: string
): Promise<MobileSpeechSetup> {
  const reply = await requestDictationSetupReply(client, {
    ...(worktreeId ? { worktreeId } : {}),
    locale: phoneSpeechLocale()
  })
  if (isLegacyDesktopSpeechSetupReply(reply)) {
    throw new DictationHostUpdateError(
      translate(
        'dictation.setup.desktopUpdateRequired',
        'Update the paired desktop Orca app to use mobile voice settings.'
      )
    )
  }
  if (isSpeechlessServerReply(reply)) {
    throw new DictationHostUpdateError(speechlessServerMessage(translate))
  }
  return interpretOrThrowRefusalMessage(
    () => dictationSetupRead.interpret(reply),
    translate('dictation.setup.loadFailed', 'Failed to load dictation models')
  )
}

async function requestDictationSetupReply(
  client: UnvalidatedRpcRequestPort,
  params: { worktreeId?: string; locale: string | undefined }
): Promise<RpcResponse> {
  try {
    return await dictationSetupRead.request(client, params)
  } catch (error) {
    if (!(error instanceof LogicalClientCutoverError)) {
      throw error
    }
    // Replay this read on authenticated replacement; mutations must surface cutover to avoid replaying unknown commits.
    return dictationSetupRead.request(client, params)
  }
}

export async function downloadDictationModel(
  client: UnvalidatedRpcRequestPort,
  modelId: string
): Promise<void> {
  const reply = await dictationModelDownload.request(client, { modelId })
  interpretOrThrowRefusalMessage(
    () => dictationModelDownload.interpret(reply),
    translate('dictation.setup.downloadFailed', 'Failed to start download')
  )
}

export async function deleteDictationModel(
  client: UnvalidatedRpcRequestPort,
  modelId: string
): Promise<MobileSpeechSetup> {
  const reply = await dictationModelDelete.request(client, {
    modelId,
    locale: phoneSpeechLocale()
  })
  return interpretOrThrowRefusalMessage(
    () => dictationModelDelete.interpret(reply),
    translate('dictation.setup.deleteFailed', 'Failed to delete model')
  )
}

export async function setDictationConfig(
  client: UnvalidatedRpcRequestPort,
  params: {
    enabled?: boolean
    modelId?: string
    dictationMode?: 'toggle' | 'hold'
    dictationHoldToRecord?: boolean
  }
): Promise<MobileSpeechSetup> {
  const reply = await dictationConfigWrite.request(client, {
    ...params,
    locale: phoneSpeechLocale()
  })
  return interpretOrThrowRefusalMessage(
    () => dictationConfigWrite.interpret(reply),
    translate('dictation.setup.updateFailed', 'Failed to update dictation settings')
  )
}

export function isModelInFlight(model: MobileSpeechModel): boolean {
  return (
    model.status === 'downloading' ||
    model.status === 'extracting' ||
    (model.status === 'not-downloaded' && model.restoring === true)
  )
}

export function modelPolling(models: readonly MobileSpeechModel[]): boolean | 'restoring' {
  if (models.some((m) => m.status !== 'not-downloaded' && isModelInFlight(m))) {
    return true
  }
  return models.some(isModelInFlight) && 'restoring'
}

// Hide the mic only when dictation was turned off with a model chosen; with none chosen a tap explains setup.
export function dictationMicHidden(setup: MobileSpeechSetup): boolean {
  return setup.enabled === false && setup.selectedModelId !== ''
}

// Mirror the host's start refusals on what it reported; absent fields or an uncatalogued (user) model stay the host's call.
export function dictationNeedsSetup(setup: MobileSpeechSetup): boolean {
  if (setup.enabled === false || setup.selectedModelId === '') {
    return true
  }
  const status = setup.models.find((m) => m.id === setup.selectedModelId)?.status
  return status !== undefined && status !== 'ready'
}

// Keep copy short and host-neutral: the paired computer may be a headless server.
export function cloudModelNeedsKey(t: Translate): string {
  return t('dictation.setup.cloudModelNeedsKey', 'Needs an OpenAI key')
}

export function dictationModelLabel(
  model: Pick<MobileSpeechModel, 'id' | 'label'>,
  t: Translate
): string {
  if (model.id === 'openai-compatible') {
    return t('dictation.setup.openAiCompatibleLabel', 'OpenAI-compatible')
  }
  return model.label ?? model.id
}

/** Hosts report every cloud model as `openai`, so the id says whose API it is. */
export function cloudModelApiName(model: Pick<MobileSpeechModel, 'id'>): string {
  return model.id === 'grok' ? 'xAI API' : 'OpenAI API'
}

export type DictationModelRowAction =
  | 'in-use'
  | 'use'
  | 'download'
  | 'downloading'
  | 'needs-api-key'

// Windows and managed SSH hosts may offer only cloud models; those rows must remain selectable.
export function dictationModelRowAction(
  model: MobileSpeechModel,
  selectedModelId: string | undefined
): DictationModelRowAction {
  if (model.status === 'ready') {
    return model.id === selectedModelId ? 'in-use' : 'use'
  }
  if (model.provider === 'openai') {
    return 'needs-api-key'
  }
  // Continue polling a slow restore even after a manual download becomes available.
  return model.status !== 'not-downloaded' && isModelInFlight(model) ? 'downloading' : 'download'
}
