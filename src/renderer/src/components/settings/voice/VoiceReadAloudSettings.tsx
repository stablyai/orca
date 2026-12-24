import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Unlink, Volume2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { ReadAloudServerStatus } from '../../../../../shared/speech/read-aloud/read-aloud-params'
import { VOICE_SETTING_ANCHORS } from './voice-pane-search'
import { ReadAloudServerDialog } from './ReadAloudServerDialog'

/** The voice server phones paired with this computer read replies aloud with. */
export function VoiceReadAloudSettings(): React.JSX.Element {
  const t = useTranslate()
  const [status, setStatus] = useState<ReadAloudServerStatus | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [pending, setPending] = useState(false)
  // Opening the form before the saved server arrives would show it blank.
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      setStatus(await window.api.speech.getReadAloudServer())
    } catch {
      setStatus(null)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const remove = async (): Promise<void> => {
    setPending(true)
    try {
      setStatus(await window.api.speech.clearReadAloudServer())
    } catch (err) {
      toast.error(
        readIpcErrorMessage(err) ??
          t('components.settings.voice.readAloud.removeFailed', 'Could not remove the voice server')
      )
    }
    setPending(false)
  }

  // An unknown server must not open a blank form over a saved one.
  const loadFailed = !loading && status === null
  const configured = status?.configured === true
  const readable = configured && !status.unreadable
  const description = !configured
    ? t(
        'components.settings.voice.readAloud.rowMissing',
        'Phones paired with this computer read replies aloud with their own voice, where they have one. Add a server to use its voice instead.'
      )
    : status.unreadable === 'sealed-elsewhere'
      ? t(
          'components.settings.voice.readAloud.rowSealedElsewhere',
          'Saved by another Orca app on this computer, which this one cannot read. Change it there, or remove it here.'
        )
      : status.unreadable
        ? t(
            'components.settings.voice.readAloud.rowUnreadable',
            'The saved voice server cannot be read. Set it up again.'
          )
        : t(
            'components.settings.voice.readAloud.rowConfigured',
            '{{model}} / {{voice}} at {{url}}',
            {
              model: status.model ?? '',
              voice: status.voice ?? '',
              url: status.baseUrl ?? ''
            }
          )

  return (
    <SettingsGroup
      id={VOICE_SETTING_ANCHORS.readAloud}
      title={t('components.settings.voice.readAloud.title', 'Read aloud')}
      description={t(
        'components.settings.voice.readAloud.description',
        'Read aloud on Orca Mobile: phones paired with this computer use it for every chat they show.'
      )}
    >
      {readable ? (
        <div data-settings-row="" className="py-3 empty:hidden">
          <UnsealedCredentialNotice
            protection={status.protection}
            credentialName={t(
              'components.settings.voice.readAloud.keyName',
              'Your voice server key'
            )}
          />
        </div>
      ) : null}
      <div data-settings-row="" className="flex items-center justify-between gap-4 py-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <Volume2 className="size-4 shrink-0 text-muted-foreground" />
            <Label>{t('components.settings.voice.readAloud.server', 'Voice server')}</Label>
            {readable ? (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <CheckCircle2 className="size-3.5" />
                {t('components.settings.voice.readAloud.connected', 'Saved')}
              </span>
            ) : null}
          </div>
          <p className="break-all text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {status?.unreadable === 'sealed-elsewhere' ? null : (
            <Button
              variant="outline"
              size="sm"
              disabled={pending || loading}
              onClick={() => {
                if (loadFailed) {
                  setLoading(true)
                  void refresh()
                } else {
                  setDialogOpen(true)
                }
              }}
            >
              {loadFailed
                ? t('common.retry', 'Retry')
                : configured
                  ? t('components.settings.voice.readAloud.edit', 'Edit')
                  : t('components.settings.voice.readAloud.setUp', 'Set up')}
            </Button>
          )}
          {configured ? (
            <button
              onClick={() => void remove()}
              aria-label={t('components.settings.voice.readAloud.remove', 'Remove voice server')}
              disabled={pending}
              className="rounded-md p-1 text-muted-foreground/50 transition-colors hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Unlink className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>
      <ReadAloudServerDialog
        open={dialogOpen}
        saved={readable ? status : null}
        onOpenChange={setDialogOpen}
        onSaved={setStatus}
      />
    </SettingsGroup>
  )
}
