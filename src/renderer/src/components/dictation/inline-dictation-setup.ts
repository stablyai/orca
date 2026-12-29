import type { VoiceSettings } from '#shared/speech/speech-types'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { loadSetupCatalog, recommendedLocalModel, speechCatalogKey } from './speech-setup-catalog'
import {
  isSpeechModelDownloading,
  isSpeechModelReady,
  type SpeechModelUpdateTarget
} from './speech-model-update-target'

export function startInlineSetup(
  read: () => VoiceSettings,
  language: () => string | undefined,
  write: (voice: VoiceSettings) => Promise<void>,
  refresh: () => Promise<void>,
  show: (target: SpeechModelUpdateTarget) => void,
  close: (reason?: 'unavailable') => void,
  previous?: SpeechModelUpdateTarget
): () => void {
  const initial = read()
  let enabled = initial.enabled
  const speech = window.api.speech
  let version = 0
  let ownedModelId = ''
  let expected = initial.sttModel
  let permission: Promise<boolean> | undefined
  let pending = Promise.resolve()
  const cancel = (id = ownedModelId): void => {
    version++
    ownedModelId = ''
    if (id) {
      pending = Promise.all([pending, speech.cancelDownload(id)])
        .then(refresh)
        .catch(() => {})
    }
  }
  const request = async (): Promise<boolean> => {
    const result = await window.api.developerPermissions.request({ id: 'microphone' })
    if (result.status === 'granted' || result.status === 'unsupported') {
      return true
    }
    if (result.openedSystemSettings) {
      toast.message(
        translate(
          'auto.components.settings.VoicePane.1eac933202',
          'Opened macOS Privacy & Security. Enable dictation again after granting access.'
        )
      )
    } else {
      toast.message(
        translate(
          'auto.components.settings.VoicePane.f9a9cf6928',
          'Microphone permission is required before enabling voice dictation.'
        )
      )
    }
    return false
  }
  const key = speechCatalogKey(initial, language())
  const checked = previous?.checked
  const catalog = checked ? Promise.resolve(checked.catalog) : loadSetupCatalog(key)
  const unchanged = () =>
    enabled === read().enabled &&
    read().sttModel === expected &&
    speechCatalogKey(read(), language()) === key
  const select = async (id?: string): Promise<void> => {
    cancel()
    const ticket = version
    const current = () => ticket === version
    const [models] = await Promise.all([catalog.catch(() => undefined), pending])
    if (!current()) {
      return
    }
    if (!unchanged()) {
      return close()
    }
    if (!models) {
      throw new Error('Speech catalog unavailable')
    }
    const initialTarget = id ? undefined : previous
    const model =
      initialTarget?.model ??
      models.find((entry) => entry.id === (id || expected)) ??
      recommendedLocalModel(models)
    if (!model) {
      return close('unavailable')
    }
    const publish = (phase: 'downloading' | 'failed' | 'tracking') =>
      show({
        model,
        retired: previous?.model.id === model.id ? previous.retired : undefined,
        inline: { phase, select: choose, cancel: () => cancel(model.id) }
      })
    publish('downloading')
    permission ??= request().catch(() => {
      toast.error(
        translate(
          'auto.components.settings.VoicePane.ad5d036ecc',
          'Could not request microphone permission. Voice dictation was not enabled.'
        )
      )
      return false
    })
    try {
      const snapshot = initialTarget?.checked
      const state = snapshot
        ? snapshot.state
        : (await speech.getModelStates(model.id)).find((entry) => entry.id === model.id)
      if (!current()) {
        return
      }
      if (!unchanged()) {
        return close()
      }
      const shouldDownload =
        model.provider === 'local' && !isSpeechModelReady(state) && !isSpeechModelDownloading(state)
      const download = async (): Promise<boolean> => {
        ownedModelId = model.id
        try {
          await speech.downloadModel(model.id)
          return true
        } catch {
          return false
        } finally {
          if (current()) {
            ownedModelId = ''
          }
        }
      }
      const transfer = shouldDownload ? download() : true
      const granted = await permission
      if (!current()) {
        return
      }
      if (!granted || !unchanged()) {
        return close()
      }
      if (!enabled || expected !== model.id) {
        const saving = write({ ...read(), enabled: true, sttModel: model.id })
        pending = saving.catch(() => {})
        await saving
        enabled = true
        expected = model.id
      }
      const success = await transfer
      if (!current()) {
        return
      }
      if (shouldDownload || !snapshot) {
        await refresh()
      }
      if (current()) {
        if (!unchanged()) {
          return close()
        }
        publish(success ? 'tracking' : 'failed')
      }
    } catch {
      if (current()) {
        publish('failed')
      }
    }
  }
  const choose = (id?: string): void => {
    void select(id).catch(() => {
      toast.error(translate('components.settings.voice.setupFailed', 'Could not set up dictation.'))
      close()
    })
  }
  choose()
  return cancel
}
