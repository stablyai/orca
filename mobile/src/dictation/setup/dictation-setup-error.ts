import type { Translate } from '../../i18n/mobile-i18n'
import {
  dictationSetupErrorMessage,
  dictationModelRowAction,
  type MobileSpeechSetup
} from '../mobile-dictation-setup'

type RequestedConfig = { enabled: boolean } | { modelId: string }

export type DictationSetupError =
  | { message: string; requested?: RequestedConfig }
  | { kind: 'load' }
  | { kind: 'download'; modelId: string }
  | { kind: 'select' | 'update'; requested: RequestedConfig }
  /** The computer, or the server it reaches, needs a newer Orca for voice setup from a phone. */
  | { kind: 'host-update' }

export function dictationSheetErrorMessage(
  error: Exclude<DictationSetupError, { kind: 'host-update' }>,
  t: Translate
): string {
  if ('message' in error) {
    return dictationSetupErrorMessage(error.message, t)
  }
  switch (error.kind) {
    case 'load':
      return t('components.dictationSetupSheet.loadFailed', 'Failed to load')
    case 'download':
      return t('components.dictationSetupSheet.downloadFailed', 'Download failed')
    case 'select':
      return t('components.dictationSetupSheet.selectFailed', 'Could not select model')
    case 'update':
      return t('components.dictationSetupSheet.updateFailed', 'Could not update')
  }
}

// A lost reply can hide a successful write. Keep the failure only while the change is missing.
export function remainingDictationError(
  failure: DictationSetupError | null,
  next: MobileSpeechSetup
): DictationSetupError | null {
  if (failure && 'kind' in failure && failure.kind === 'download') {
    const model = next.models.find((row) => row.id === failure.modelId)
    return model && dictationModelRowAction(model, next.selectedModelId) === 'download'
      ? failure
      : null
  }
  const requested = failure && 'requested' in failure ? failure.requested : null
  if (
    requested &&
    ('modelId' in requested
      ? requested.modelId !== next.selectedModelId
      : requested.enabled !== (next.enabled === true))
  ) {
    return failure
  }
  return null
}
