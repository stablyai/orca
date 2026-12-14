import { useEffect, useId, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../../ui/button'
import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import type { LiveVoiceEngine, VoiceSettings } from '../../../../../shared/speech/speech-types'
import {
  GEMINI_LIVE_DEFAULT_VOICE,
  GEMINI_LIVE_VOICES,
  isGeminiLiveVoiceName
} from '../../../../../shared/agent-session/gemini-live-voice'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { GeminiLiveApiKeyDialog } from './GeminiLiveApiKeyDialog'
import {
  clearGeminiLiveApiKeyOnHost,
  fetchGeminiLiveApiKeyStatus,
  saveGeminiLiveApiKeyOnHost
} from './gemini-live-key-actions'

// Radix Select cannot hold an empty value, and no Codex voice name has a colon.
const CODEX_DEFAULT_VALUE = 'codex:default'

function voiceLabel(voice: string): string {
  return `${voice.charAt(0).toUpperCase()}${voice.slice(1)}`
}

/** Conversational live voice settings for native chats, separate from dictation. */
export function VoiceCodexVoiceModeSettings({
  voiceSettings,
  voices,
  listing,
  onRefresh,
  onUpdateVoiceSettings
}: {
  voiceSettings: VoiceSettings
  /** What the most recent running Codex chat listed; null until one has. */
  voices: readonly string[] | null
  listing: boolean
  /** Asks the last Codex chat shown again; absent before any Codex chat was opened. */
  onRefresh?: () => void
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const engineLabelId = useId()
  const voiceLabelId = useId()
  const engine: LiveVoiceEngine = voiceSettings.liveVoiceEngine ?? 'codex'
  const chosenCodexVoice = voiceSettings.codexVoice
  const chosenGeminiVoice = isGeminiLiveVoiceName(voiceSettings.geminiLiveVoice)
    ? voiceSettings.geminiLiveVoice
    : GEMINI_LIVE_DEFAULT_VOICE
  const codexOptions =
    chosenCodexVoice && !voices?.includes(chosenCodexVoice)
      ? [chosenCodexVoice, ...(voices ?? [])]
      : (voices ?? [])
  const refreshLabel = t('components.settings.voice.codexVoiceMode.refresh', 'List voices again')
  const [geminiDialogOpen, setGeminiDialogOpen] = useState(false)
  const [geminiKeyDraft, setGeminiKeyDraft] = useState('')
  const [geminiKeyPending, setGeminiKeyPending] = useState(false)
  const [geminiKeyError, setGeminiKeyError] = useState<string | null>(null)
  const [geminiKeyProtection, setGeminiKeyProtection] = useState<SecretAtRestProtection | null>(
    null
  )
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (engine !== 'gemini-live') {
      return
    }
    let cancelled = false
    void fetchGeminiLiveApiKeyStatus().then((status) => {
      if (cancelled || !status) {
        return
      }
      setGeminiKeyProtection(status.protection)
      if (status.configured !== Boolean(voiceSettings.geminiLiveApiKeyConfigured)) {
        onUpdateVoiceSettings({ geminiLiveApiKeyConfigured: status.configured })
      }
    })
    return () => {
      cancelled = true
    }
  }, [engine, onUpdateVoiceSettings, voiceSettings.geminiLiveApiKeyConfigured])

  const geminiKeyConfigured = Boolean(voiceSettings.geminiLiveApiKeyConfigured)

  const handleSaveGeminiKey = async (): Promise<void> => {
    setGeminiKeyPending(true)
    setGeminiKeyError(null)
    const outcome = await saveGeminiLiveApiKeyOnHost(geminiKeyDraft).then(
      (status) => ({ ok: true as const, status }),
      (error: unknown) => ({ ok: false as const, error })
    )
    if (!mountedRef.current) {
      return
    }
    setGeminiKeyPending(false)
    if (outcome.ok) {
      setGeminiKeyProtection(outcome.status.protection)
      onUpdateVoiceSettings({ geminiLiveApiKeyConfigured: true })
      setGeminiDialogOpen(false)
      setGeminiKeyDraft('')
      setGeminiKeyError(null)
      toast.success(
        t('components.settings.voice.codexVoiceMode.geminiKeySaved', 'Gemini Live API key saved')
      )
      return
    }
    const rawMessage = readIpcErrorMessage(outcome.error)
    const message =
      rawMessage && /keychain/i.test(rawMessage)
        ? t(
            'components.settings.voice.codexVoiceMode.geminiKeyKeychainUnavailable',
            'Gemini Live requires an available OS keychain on this host.'
          )
        : (rawMessage ??
          t(
            'components.settings.voice.codexVoiceMode.geminiKeySaveFailed',
            'Failed to save Gemini Live API key'
          ))
    setGeminiKeyError(message)
    toast.error(message)
  }

  const handleClearGeminiKey = async (): Promise<void> => {
    setGeminiKeyPending(true)
    const outcome = await clearGeminiLiveApiKeyOnHost().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    )
    if (!mountedRef.current) {
      return
    }
    setGeminiKeyPending(false)
    if (outcome.ok) {
      setGeminiKeyProtection(null)
      onUpdateVoiceSettings({ geminiLiveApiKeyConfigured: false })
      setGeminiDialogOpen(false)
      setGeminiKeyDraft('')
      toast.success(
        t(
          'components.settings.voice.codexVoiceMode.geminiKeyCleared',
          'Gemini Live API key cleared'
        )
      )
      return
    }
    toast.error(
      readIpcErrorMessage(outcome.error) ??
        t(
          'components.settings.voice.codexVoiceMode.geminiKeyClearFailed',
          'Failed to clear Gemini Live API key'
        )
    )
  }

  return (
    <>
      <SettingsGroup
        bodyClassName="@container"
        title={t('components.settings.voice.codexVoiceMode.title', 'Voice mode')}
        description={t(
          'components.settings.voice.codexVoiceMode.description',
          'Talk out loud in a native chat. Separate from dictation.'
        )}
      >
        <SettingsRow
          className="flex-col items-stretch @lg:flex-row @lg:items-center"
          label={t('components.settings.voice.codexVoiceMode.engineLabel', 'Engine')}
          labelId={engineLabelId}
          description={
            engine === 'gemini-live'
              ? t(
                  'components.settings.voice.codexVoiceMode.geminiEngineDescription',
                  'Official Gemini 4 Live API on the host. Works in any native chat and delegates workspace tasks to its agent.'
                )
              : t(
                  'components.settings.voice.codexVoiceMode.serviceDescription',
                  "Codex's native OpenAI voice, using your Codex sign-in."
                )
          }
          control={
            <Select
              value={engine}
              onValueChange={(value) => {
                if (value === 'codex' || value === 'gemini-live') {
                  onUpdateVoiceSettings({
                    liveVoiceEngine: value === 'codex' ? undefined : 'gemini-live'
                  })
                }
              }}
            >
              <SelectTrigger size="sm" className="min-w-40" aria-labelledby={engineLabelId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="codex">
                  {t('components.settings.voice.codexVoiceMode.engineCodex', 'Codex (WebRTC)')}
                </SelectItem>
                <SelectItem value="gemini-live">
                  {t('components.settings.voice.codexVoiceMode.engineGeminiLive', 'Gemini 4 Live')}
                </SelectItem>
              </SelectContent>
            </Select>
          }
        />

        {engine === 'codex' ? (
          <SettingsRow
            className="flex-col items-stretch @lg:flex-row @lg:items-center"
            label={t('components.settings.voice.codexVoiceMode.voiceLabel', 'Voice')}
            labelId={voiceLabelId}
            description={
              voices
                ? t(
                    'components.settings.voice.codexVoiceMode.voiceDescription',
                    'From your latest Codex chat. Start Voice mode to hear it.'
                  )
                : t(
                    'components.settings.voice.codexVoiceMode.voicesUnlisted',
                    'Send a message in a Codex chat, then list voices again.'
                  )
            }
            control={
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={refreshLabel}
                  title={refreshLabel}
                  disabled={!onRefresh || listing}
                  onClick={onRefresh}
                >
                  <RefreshCw className={`size-3.5 ${listing ? 'motion-safe:animate-spin' : ''}`} />
                </Button>
                <Select
                  value={chosenCodexVoice ?? CODEX_DEFAULT_VALUE}
                  onValueChange={(value) =>
                    onUpdateVoiceSettings({
                      codexVoice: value === CODEX_DEFAULT_VALUE ? undefined : value
                    })
                  }
                >
                  <SelectTrigger size="sm" className="min-w-32" aria-labelledby={voiceLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={CODEX_DEFAULT_VALUE}>
                      {t('components.settings.voice.codexVoiceMode.defaultVoice', 'Codex default')}
                    </SelectItem>
                    {codexOptions.map((voice) => (
                      <SelectItem key={voice} value={voice}>
                        {voiceLabel(voice)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            }
          />
        ) : (
          <>
            {geminiKeyConfigured ? (
              <div data-settings-row="" className="py-3 empty:hidden">
                <UnsealedCredentialNotice
                  protection={geminiKeyProtection}
                  credentialName={t(
                    'components.settings.voice.codexVoiceMode.geminiKeyName',
                    'Your Gemini Live API key'
                  )}
                />
              </div>
            ) : null}
            <SettingsRow
              className="flex-col items-stretch @lg:flex-row @lg:items-center"
              label={t('components.settings.voice.codexVoiceMode.geminiKeyLabel', 'Gemini API key')}
              description={
                geminiKeyConfigured
                  ? t(
                      'components.settings.voice.codexVoiceMode.geminiKeyRowConfigured',
                      'Saved on this host for Gemini Live voice calls. Separate from Antigravity sign-in.'
                    )
                  : t(
                      'components.settings.voice.codexVoiceMode.geminiKeyRowMissing',
                      'Required for Gemini 4 Live. Stored on the host and never exposed to the UI.'
                    )
              }
              control={
                <div className="flex items-center gap-2">
                  {geminiKeyConfigured ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={geminiKeyPending}
                      onClick={() => void handleClearGeminiKey()}
                    >
                      {t('components.settings.voice.codexVoiceMode.geminiKeyClearShort', 'Clear')}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={geminiKeyPending}
                    onClick={() => {
                      setGeminiKeyDraft('')
                      setGeminiKeyError(null)
                      setGeminiDialogOpen(true)
                    }}
                  >
                    {geminiKeyConfigured
                      ? t('components.settings.voice.codexVoiceMode.geminiKeyUpdate', 'Update key')
                      : t(
                          'components.settings.voice.codexVoiceMode.geminiKeyConfigure',
                          'Configure'
                        )}
                  </Button>
                </div>
              }
            />
            <SettingsRow
              className="flex-col items-stretch @lg:flex-row @lg:items-center"
              label={t('components.settings.voice.codexVoiceMode.voiceLabel', 'Voice')}
              labelId={voiceLabelId}
              description={t(
                'components.settings.voice.codexVoiceMode.geminiVoiceDescription',
                'Prebuilt voice for Gemini 4 Live audio output.'
              )}
              control={
                <Select
                  value={chosenGeminiVoice}
                  onValueChange={(value) => {
                    if (isGeminiLiveVoiceName(value)) {
                      onUpdateVoiceSettings({
                        geminiLiveVoice: value === GEMINI_LIVE_DEFAULT_VOICE ? undefined : value
                      })
                    }
                  }}
                >
                  <SelectTrigger size="sm" className="min-w-32" aria-labelledby={voiceLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {GEMINI_LIVE_VOICES.map((voice) => (
                      <SelectItem key={voice} value={voice}>
                        {voice}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
            />
          </>
        )}
      </SettingsGroup>

      <GeminiLiveApiKeyDialog
        open={geminiDialogOpen}
        configured={geminiKeyConfigured}
        apiKeyDraft={geminiKeyDraft}
        pending={geminiKeyPending}
        errorMessage={geminiKeyError}
        onOpenChange={(open) => {
          setGeminiDialogOpen(open)
          if (!open) {
            setGeminiKeyError(null)
          }
        }}
        onApiKeyDraftChange={(value) => {
          setGeminiKeyDraft(value)
          if (geminiKeyError) {
            setGeminiKeyError(null)
          }
        }}
        onSave={() => void handleSaveGeminiKey()}
        onClear={() => void handleClearGeminiKey()}
      />
    </>
  )
}
