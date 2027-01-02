import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { ReadAloudVoice } from '#shared/speech/speech-types'
import { languageDisplayName } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { Button } from '../../ui/button'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { cancelSpeechModelDownload, startSpeechModelDownload } from './speech-model-download'

export function VoiceReadAloudSetting(): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [voices, setVoices] = useState<ReadAloudVoice[]>([])
  const refresh = useCallback((): void => {
    void window.api.speech
      .getReadAloudVoices?.()
      .then(setVoices)
      .catch(() => {})
  }, [])
  useEffect(() => {
    refresh()
    return window.api.speech.onDownloadProgress(refresh)
  }, [refresh])
  if (voices.length === 0) {
    return null
  }

  const deleteVoice = (id: string): void => {
    void window.api.speech
      .deleteModel(id)
      .catch((error: unknown) =>
        toast.error(
          t('components.settings.voice.readAloud.deleteFailed', "Couldn't delete the voice"),
          { description: readIpcErrorMessage(error) }
        )
      )
      .finally(refresh)
  }

  return (
    <SettingsGroup
      title={t('components.native-chat.readAloud.start', 'Read aloud')}
      description={t(
        'components.settings.voice.readAloud.description',
        'Speaks chat replies on this computer, with a Kyutai Pocket TTS voice (CC BY 4.0).'
      )}
    >
      {voices.map(({ id, language, status, progress = 0, sizeBytes }) => {
        const total = Math.round(sizeBytes / 1_000_000)
        const [action, onClick] =
          status === 'ready'
            ? [t('common.delete', 'Delete'), () => deleteVoice(id)]
            : status === 'downloading'
              ? [t('common.cancel', 'Cancel'), () => cancelSpeechModelDownload(id, refresh)]
              : [
                  t('components.settings.voice.models.download', 'Download'),
                  () => startSpeechModelDownload(id, refresh)
                ]
        return (
          <SettingsRow
            key={id}
            labelId={`${id}-label`}
            label={languageDisplayName(language, intlLocale)}
            description={
              status === 'downloading'
                ? t(
                    'components.settings.voice.models.downloadingProgress',
                    'Downloading, {{done}} of {{total}} MB ({{percent}}%)',
                    {
                      done: Math.round(progress * total),
                      total,
                      percent: Math.round(progress * 100)
                    }
                  )
                : t('auto.components.settings.VoicePane.91980ce124', '{{value0}} MB', {
                    value0: total
                  })
            }
            control={
              <Button
                id={`${id}-action`}
                aria-labelledby={`${id}-action ${id}-label`}
                variant="outline"
                size="xs"
                onClick={onClick}
              >
                {action}
              </Button>
            }
          />
        )
      })}
    </SettingsGroup>
  )
}
