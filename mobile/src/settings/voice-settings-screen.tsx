import { useCallback, useRef, useState, type ReactNode } from 'react'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { View } from 'react-native'
import type { VoiceSettingsOperations } from './voice-settings-operations'
import { voiceSettingsErrorMessage, type VoiceSettingsError } from './voice-settings-error'
import { describeLoadError } from '../components/feedback/load-error-description'
import { Presence } from '../components/motion/AutoHeight'
import { triggerError } from '../platform/haptics/haptics'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { PickerModal } from '../components/sheets/PickerModal'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListRow } from '../components/list/ListGroup'
import { VoiceModelList } from '../dictation/setup/VoiceModelList'
import { useDictationSetupPoller } from '../dictation/use-dictation-setup-poller'
import {
  DictationHostUpdateError,
  dictationModelLabel,
  isModelInFlight,
  modelPolling,
  type MobileSpeechModel,
  type MobileSpeechSetup
} from '../dictation/mobile-dictation-setup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import {
  dictationShortcutMode,
  dictationShortcutModeSettings
} from '#shared/speech/dictation/dictation-shortcut-mode'
import { SettingsNote, SettingsScreen, SettingsSection } from './settings-screen-frame'
import { VoiceComputersUnreachable, VoiceSettingsReadFailure } from './voice-settings-unavailable'
import { VoiceTranscribeOnSection } from './voice-transcribe-on-section'
import { dictationModes, isDictationShortcutMode } from './voice-dictation-modes'
import { withDictationChange } from './voice-dictation-change'
import {
  VoiceDeepgramSection,
  VoiceLanguagePicker,
  VoiceLanguageRow
} from './voice-dictation-options'
import { WaitSpinner } from '../components/feedback/WaitSpinner'

const POLL_INTERVAL_MS = 1500

type ModelBusyAction = { modelId: string; type: 'download' | 'select' | 'delete' }
export default function VoiceSettingsScreen({
  operations,
  hostId,
  hostName,
  connecting = false,
  offlineComputers,
  onReconnect,
  onPair,
  focused,
  onBack
}: {
  operations: VoiceSettingsOperations | null
  /** The computer whose dictation this edits, for the update notice when its Orca is too old. */
  hostId?: string
  /** The computer whose dictation this edits; shown so it's never changed silently. */
  hostName?: string
  /** A paired computer is still dialing, so the screen is loading rather than unpaired. */
  connecting?: boolean
  /** The paired computers, none of which answers; empty when nothing is paired. */
  offlineComputers: readonly { id: string; name: string }[]
  onReconnect: () => void
  onPair: () => void
  focused: boolean
  onBack: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [setup, setSetup] = useState<MobileSpeechSetup | null>(null)
  const [loading, setLoading] = useState(true)
  // A read clears only its own failure, so a background re-read cannot hide why a change failed.
  const [loadError, setLoadError] = useState<VoiceSettingsError | null>(null)
  // The computer's Orca predates voice settings from a phone: the shared update notice says so.
  const [hostTooOld, setHostTooOld] = useState(false)
  const [error, setError] = useState<VoiceSettingsError | null>(null)
  const [busyAction, setBusyAction] = useState<ModelBusyAction | null>(null)
  const [modelFailure, setModelFailure] = useState<{
    modelId: string
    error: VoiceSettingsError
  } | null>(null)
  // What the computer last said, to put a refused change back to.
  const confirmedSetup = useRef<MobileSpeechSetup | null>(null)
  // The connection the last failure came from; null for one made while the computer was away.
  const failedOn = useRef<VoiceSettingsOperations | null>(null)
  const requestEpoch = useRef(0)
  const pendingChanges = useRef(0)
  const rereadWhenSettled = useRef(false)
  const [modelDrawerOpen, setModelDrawerOpen] = useState(false)
  const [modePickerOpen, setModePickerOpen] = useState(false)
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false)
  // A choice made while disconnected would be dropped without a word.
  if (!operations && languagePickerOpen) {
    setLanguagePickerOpen(false)
  }
  const adoptSetup = useCallback((next: MobileSpeechSetup) => {
    confirmedSetup.current = next
    setSetup(next)
  }, [])
  const refresh = useCallback(async () => {
    if (!operations) {
      return false
    }
    // A read sent during a change can predate it: the host clears a deleted model only after removing its files.
    if (pendingChanges.current > 0) {
      return undefined
    }
    const epoch = requestEpoch.current
    // The serialized read owns its spinner so retries hide stale errors and no competing read clears it.
    setLoading(true)
    try {
      const next = await operations.load()
      if (epoch !== requestEpoch.current) {
        return undefined
      }
      adoptSetup(next)
      setLoadError(null)
      setHostTooOld(false)
      // Back from an outage, the rows are true again and what failed meanwhile has nothing left to say.
      if (failedOn.current !== operations) {
        setError(null)
        setModelFailure(null)
      }
      return modelPolling(next.models)
    } catch (err) {
      if (epoch === requestEpoch.current) {
        setLoadError(err instanceof Error ? { message: err.message } : 'loadFailed')
        setHostTooOld(err instanceof DictationHostUpdateError)
      }
      return undefined
    } finally {
      setLoading(false)
    }
  }, [adoptSetup, operations])

  const polling = setup?.models.some(isModelInFlight) ?? false
  const refreshSetup = useDictationSetupPoller({
    visible: focused && operations !== null,
    polling,
    refresh,
    intervalMs: POLL_INTERVAL_MS
  })

  // Only the newest change's reply is applied; after a skipped reply or a failure, re-read once all changes settle.
  const sendChange = useCallback(
    async <T,>(
      send: () => Promise<T>
    ): Promise<
      { ok: true; reply: T; latest: boolean } | { ok: false; error: unknown; latest: boolean }
    > => {
      const epoch = ++requestEpoch.current
      pendingChanges.current += 1
      try {
        const reply = await send()
        const latest = epoch === requestEpoch.current
        rereadWhenSettled.current ||= !latest
        return { ok: true, reply, latest }
      } catch (error) {
        rereadWhenSettled.current = true
        return { ok: false, error, latest: epoch === requestEpoch.current }
      } finally {
        pendingChanges.current -= 1
        if (pendingChanges.current === 0 && rereadWhenSettled.current) {
          rereadWhenSettled.current = false
          void refreshSetup()
        }
      }
    },
    [refreshSetup]
  )

  const configure = useCallback(
    async (params: Parameters<VoiceSettingsOperations['configure']>[0]) => {
      if (!operations) {
        triggerError()
        failedOn.current = null
        setError('unreachable')
        return
      }
      setError(null)
      setSetup((prev) => (prev ? withDictationChange(prev, params) : prev))
      const result = await sendChange(() => operations.configure(params))
      if (!result.latest) {
        // If the newer change still on its way fails, this is what it goes back to.
        if (result.ok && pendingChanges.current > 0) {
          confirmedSetup.current = result.reply
        }
        return
      }
      if (result.ok) {
        adoptSetup(result.reply)
      } else {
        triggerError()
        setSetup(confirmedSetup.current)
        failedOn.current = operations
        setError(result.error instanceof Error ? { message: result.error.message } : 'updateFailed')
      }
    },
    [adoptSetup, operations, sendChange]
  )

  const failModel = (modelId: string, error: unknown, fallback: VoiceSettingsError) => {
    triggerError()
    failedOn.current = operations
    setModelFailure({
      modelId,
      error: error instanceof Error ? { message: error.message } : fallback
    })
  }

  const handleUseModel = useCallback(
    async (model: MobileSpeechModel) => {
      if (!operations) {
        failModel(model.id, null, 'unreachable')
        return
      }
      setBusyAction({ modelId: model.id, type: 'select' })
      setError(null)
      setModelFailure(null)
      const result = await sendChange(() =>
        operations.configure({ enabled: true, modelId: model.id })
      )
      if (!result.ok) {
        failModel(model.id, result.error, 'selectModelFailed')
      } else if (result.latest) {
        adoptSetup(result.reply)
        setModelDrawerOpen(false)
      }
      setBusyAction(null)
    },
    [adoptSetup, operations, sendChange]
  )

  const handleDownload = useCallback(
    async (model: MobileSpeechModel) => {
      if (!operations) {
        failModel(model.id, null, 'unreachable')
        return
      }
      requestEpoch.current += 1
      setBusyAction({ modelId: model.id, type: 'download' })
      setError(null)
      setModelFailure(null)
      try {
        await operations.download(model.id)
        await refreshSetup()
      } catch (err) {
        failModel(model.id, err, 'downloadFailed')
      } finally {
        setBusyAction(null)
      }
    },
    [operations, refreshSetup]
  )

  const handleDelete = useCallback(
    async (model: MobileSpeechModel) => {
      if (!operations) {
        failModel(model.id, null, 'unreachable')
        return
      }
      const deletedSelectedModel = setup?.selectedModelId === model.id
      setBusyAction({ modelId: model.id, type: 'delete' })
      setError(null)
      setModelFailure(null)
      const result = await sendChange(() => operations.delete(model.id))
      if (!result.ok) {
        failModel(model.id, result.error, 'deleteFailed')
      } else if (result.latest) {
        adoptSetup(result.reply)
        if (deletedSelectedModel) {
          setModelDrawerOpen(false)
        }
      }
      setBusyAction(null)
    },
    [adoptSetup, operations, sendChange, setup?.selectedModelId]
  )

  const enabled = setup?.enabled ?? false
  const offersAuto = setup?.dictationHoldToRecord !== undefined
  const selectedModel = setup?.models.find((m) => m.id === setup.selectedModelId)
  const selectedModelLabel = selectedModel
    ? dictationModelLabel(selectedModel, t)
    : t('settings.voiceSettingsScreen.noneSelected', 'None selected')
  const unreachable = operations === null && !connecting
  const readFailure =
    setup === null && loadError
      ? {
          message: voiceSettingsErrorMessage(t, loadError) ?? '',
          details:
            typeof loadError === 'object' ? describeLoadError(loadError.message, t).details : null
        }
      : null
  // A read that fails under rows already drawn, or a model after its sheet closed, still has to be said.
  const shownError = voiceSettingsErrorMessage(
    t,
    error ?? (modelDrawerOpen ? null : (modelFailure?.error ?? null)) ?? loadError
  )

  const modes = dictationModes(t, offersAuto)
  const mode = setup ? (offersAuto ? dictationShortcutMode(setup) : setup.dictationMode) : undefined
  const editable = setup !== null && operations !== null

  return (
    <SettingsScreen
      title={t('settings.voiceSettingsScreen.title', 'Voice')}
      onBack={onBack}
      overlays={
        <>
          <PickerModal
            visible={modePickerOpen}
            title={t('settings.voiceSettingsScreen.mode', 'Mode')}
            subtitle={hostName}
            options={modes}
            selected={mode ?? ''}
            onSelect={(next) => {
              if (isDictationShortcutMode(next)) {
                void configure(dictationShortcutModeSettings(next))
              }
            }}
            onClose={() => setModePickerOpen(false)}
          />
          <VoiceLanguagePicker
            visible={languagePickerOpen}
            setup={setup}
            hostName={hostName}
            onSelect={(dictationLanguage) => void configure({ dictationLanguage })}
            onClose={() => setLanguagePickerOpen(false)}
          />
          <VoiceModelsSheet
            visible={modelDrawerOpen}
            hostName={hostName}
            onClose={() => {
              setModelDrawerOpen(false)
              setModelFailure(null)
            }}
          >
            {setup ? (
              <VoiceModelList
                setup={setup}
                disabled={false}
                busyAction={busyAction}
                failure={
                  modelFailure && {
                    modelId: modelFailure.modelId,
                    message: voiceSettingsErrorMessage(t, modelFailure.error) ?? ''
                  }
                }
                onUseModel={(m) => void handleUseModel(m)}
                onDownload={(m) => void handleDownload(m)}
                onDelete={(m) => void handleDelete(m)}
              />
            ) : null}
          </VoiceModelsSheet>
        </>
      }
    >
      {unreachable ? (
        <VoiceComputersUnreachable
          computers={offlineComputers}
          onReconnect={onReconnect}
          onPair={onPair}
        />
      ) : setup === null && hostTooOld ? (
        <SettingsSection first>
          <HostUpdateNotice
            variant="row"
            {...(hostId ? { hostId } : {})}
            {...(hostName ? { hostName } : {})}
            feature={t(
              'settings.voiceSettingsScreen.hostUpdateFeature',
              'Voice settings need a newer version.'
            )}
          />
        </SettingsSection>
      ) : readFailure ? (
        <VoiceSettingsReadFailure
          failure={readFailure}
          retrying={loading}
          onRetry={() => void refreshSetup()}
        />
      ) : (
        <>
          <DictationSwitchSection
            enabled={setup ? enabled : undefined}
            hostName={hostName}
            disabled={operations === null}
            onChange={(enabled) => void configure({ enabled })}
          />
          <Presence>
            {setup === null || enabled ? (
              <SettingsSection>
                <ListRow
                  key="mode"
                  title={t('settings.voiceSettingsScreen.mode', 'Mode')}
                  value={setup ? modes.find((option) => option.value === mode)?.label : '…'}
                  picker
                  testID="voice-mode"
                  onPress={editable ? () => setModePickerOpen(true) : undefined}
                />
                <ListRow
                  key="model"
                  title={t('settings.voiceSettingsScreen.model', 'Model')}
                  value={setup ? selectedModelLabel : '…'}
                  picker
                  testID="voice-model-picker"
                  onPress={editable ? () => setModelDrawerOpen(true) : undefined}
                />
                {setup ? (
                  <VoiceLanguageRow setup={setup} onPress={() => setLanguagePickerOpen(true)} />
                ) : null}
              </SettingsSection>
            ) : null}
          </Presence>
          <Presence>{shownError ? <SettingsNote error>{shownError}</SettingsNote> : null}</Presence>
          {editable && enabled ? (
            <VoiceDeepgramSection setup={setup} onChange={(change) => void configure(change)} />
          ) : null}
        </>
      )}
      <VoiceTranscribeOnSection />
    </SettingsScreen>
  )
}

function DictationSwitchSection({
  enabled,
  hostName,
  disabled,
  onChange
}: {
  /** Undefined until the computer has said. */
  enabled: boolean | undefined
  hostName?: string
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  const t = useMobileTranslation()
  const title = t('settings.voiceSettingsScreen.dictation', 'Dictation')
  return (
    <>
      <SettingsSection first>
        <ListRow
          key="enabled"
          title={title}
          subtitle={
            hostName
              ? t('settings.voiceSettingsScreen.runsOn', 'Runs on {{name}}', { name: hostName })
              : undefined
          }
          accessory={
            enabled !== undefined ? (
              <MobileSwitch
                testID="voice-enabled"
                accessibilityLabel={title}
                value={enabled}
                disabled={disabled}
                onValueChange={onChange}
              />
            ) : (
              <WaitSpinner />
            )
          }
        />
      </SettingsSection>
      <Presence>
        {enabled === false ? (
          <SettingsNote>
            {t(
              'settings.voiceSettingsScreen.dictationOffFooter',
              'Talk instead of typing in chats and terminals.'
            )}
          </SettingsNote>
        ) : null}
      </Presence>
    </>
  )
}

function VoiceModelsSheet({
  visible,
  hostName,
  onClose,
  children
}: {
  visible: boolean
  hostName?: string
  onClose: () => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      <SheetHeader
        title={t('settings.voiceSettingsScreen.model', 'Model')}
        subtitle={hostName}
        onClose={onClose}
      />
      {children ? (
        <View style={styles.models}>
          {children}
          <SettingsNote>
            {t(
              'settings.voiceSettingsScreen.swipeToDelete',
              'Swipe a downloaded model left to delete it.'
            )}
          </SettingsNote>
        </View>
      ) : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  models: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }
}))
