import { useCallback, useState } from 'react'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { StyleSheet } from 'react-native'
import { Download } from 'lucide-react-native'
import { StatusBadge } from '../../ui/components/Badge'
import { Button } from '../../ui/components/Button'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import { Sheet } from '../../ui/components/Sheet'
import { SheetHeader } from '../../ui/components/sheet-header'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import { useDictationSetupPoller } from '../use-dictation-setup-poller'
import {
  cloudModelNeedsKey,
  dictationModelRowAction,
  downloadDictationModel,
  DictationHostUpdateError,
  fetchDictationSetup,
  isModelInFlight,
  setDictationConfig,
  type MobileSpeechModel,
  type MobileSpeechSetup
} from '../mobile-dictation-setup'

const POLL_INTERVAL_MS = 1500

type Props = {
  visible: boolean
  client: RpcClient | null
  onClose: () => void
  // Called after the user reaches a ready+enabled state, so the caller can retry.
  onReady?: () => void
}

type SetupError =
  | { message: string }
  | { kind: 'load' | 'download' | 'select' | 'update' }
  /** The computer, or the server it reaches, needs a newer Orca for voice setup from a phone. */
  | { kind: 'host-update' }

function setupErrorMessage(
  error: Exclude<SetupError, { kind: 'host-update' }>,
  t: Translate
): string {
  if ('message' in error) {
    return error.message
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

function formatSize(bytes: number | null | undefined, t: Translate, locale: string): string {
  if (!bytes) {
    return ''
  }
  return t('components.dictationSetupSheet.modelSize', '{{size}} MB', {
    size: Math.round(bytes / 1_000_000).toLocaleString(locale)
  })
}

function modelMetadata(model: MobileSpeechModel, t: Translate, locale: string): string {
  const details =
    model.provider === 'openai' ? 'OpenAI API' : formatSize(model.sizeBytes, t, locale)
  if (isModelInFlight(model) && model.progress != null) {
    return t('components.dictationSetupSheet.modelProgress', '{{details}} · {{progress}}%', {
      details,
      progress: Math.round(model.progress * 100).toLocaleString(locale)
    })
  }
  return model.status === 'extracting'
    ? t('components.dictationSetupSheet.modelExtracting', '{{details}} · extracting…', { details })
    : details
}

// Configure paired computer’s dictation/model from phone; poll while download is in flight.
export function MobileDictationSetupSheet({ visible, client, onClose, onReady }: Props) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const [setup, setSetup] = useState<MobileSpeechSetup | null>(null)
  const [error, setError] = useState<SetupError | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const refresh = useCallback(async (): Promise<boolean | undefined> => {
    if (!client) {
      return false
    }
    try {
      const next = await fetchDictationSetup(client)
      setSetup(next)
      setError(null)
      return next.models.some(isModelInFlight)
    } catch (err) {
      setError(
        err instanceof DictationHostUpdateError
          ? { kind: 'host-update' }
          : err instanceof Error
            ? { message: err.message }
            : { kind: 'load' }
      )
      return undefined
    }
  }, [client])

  const polling = setup?.models.some(isModelInFlight) ?? false
  const refreshSetup = useDictationSetupPoller({
    visible: visible && client !== null,
    polling,
    refresh,
    intervalMs: POLL_INTERVAL_MS
  })

  const [wasVisible, setWasVisible] = useState(visible)
  if (wasVisible !== visible) {
    setWasVisible(visible)
    if (visible) {
      setError(null)
    }
  }

  const handleDownload = useCallback(
    async (model: MobileSpeechModel) => {
      if (!client) {
        return
      }
      // The download starts on the computer now; its end is shown, not buzzed.
      triggerSelection()
      setBusy(model.id)
      setError(null)
      try {
        await downloadDictationModel(client, model.id)
        await refreshSetup()
      } catch (err) {
        triggerError()
        setError(err instanceof Error ? { message: err.message } : { kind: 'download' })
      } finally {
        setBusy(null)
      }
    },
    [client, refreshSetup]
  )

  const handleUseModel = useCallback(
    async (model: MobileSpeechModel) => {
      if (!client) {
        return
      }
      triggerSelection()
      setBusy(model.id)
      setError(null)
      try {
        const next = await setDictationConfig(client, { enabled: true, modelId: model.id })
        setSetup(next)
        onReady?.()
      } catch (err) {
        triggerError()
        setError(err instanceof Error ? { message: err.message } : { kind: 'select' })
      } finally {
        setBusy(null)
      }
    },
    [client, onReady]
  )

  const handleToggleEnabled = useCallback(
    async (enabled: boolean) => {
      if (!client) {
        return
      }
      setError(null)
      try {
        setSetup(await setDictationConfig(client, { enabled }))
      } catch (err) {
        setError(err instanceof Error ? { message: err.message } : { kind: 'update' })
      }
    },
    [client]
  )

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      header={
        <SheetHeader
          kind="picker"
          title={t('components.dictationSetupSheet.title', 'Set up voice dictation')}
          onClose={onClose}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      <View className="pb-4">
        {/* Under the centred title, as an action sheet's message. */}
        <Text variant="footnote" tone="muted" className="px-4 pt-2 pb-4 text-center">
          {t(
            'components.dictationSetupSheet.description',
            'Download or pick a model and enable dictation on the paired computer — all from here.'
          )}
        </Text>

        {setup === null ? (
          <View className="items-center py-8">
            <Spinner />
          </View>
        ) : (
          <>
            <ListSection variant="plain">
              <ListRow
                title={t('components.dictationSetupSheet.enabled', 'Dictation enabled')}
                toggle={{
                  accessibilityLabel: t(
                    'components.dictationSetupSheet.enabled',
                    'Dictation enabled'
                  ),
                  value: setup.enabled === true,
                  onValueChange: (v) => void handleToggleEnabled(v)
                }}
              />
            </ListSection>
            <View className="ml-4 bg-separator" style={{ height: StyleSheet.hairlineWidth }} />

            {setup.models.map((model) => {
              const action = dictationModelRowAction(model, setup.selectedModelId)
              const rowBusy = busy === model.id
              return (
                // Paper's two-line row: the model over its size, the row's one action trailing.
                <View key={model.id} className="flex-row items-center gap-3 px-4 py-3">
                  <View className="min-w-0 flex-1">
                    <View className="flex-row items-center gap-2">
                      <Text numberOfLines={1} className="shrink">
                        {model.label}
                      </Text>
                      {model.recommended ? (
                        <StatusBadge
                          label={t('components.dictationSetupSheet.recommended', 'Recommended')}
                          tone="success"
                        />
                      ) : null}
                    </View>
                    <Text variant="subhead" tone="muted">
                      {modelMetadata(model, t, intlLocale)}
                    </Text>
                  </View>
                  {action === 'needs-api-key' ? (
                    <Text variant="footnote" tone="muted" className="shrink">
                      {cloudModelNeedsKey(t)}
                    </Text>
                  ) : action === 'in-use' ? (
                    <StatusBadge
                      label={t('components.dictationSetupSheet.inUse', 'In use')}
                      tone="success"
                    />
                  ) : action === 'use' ? (
                    <Button
                      label={t('components.dictationSetupSheet.use', 'Use')}
                      accessibilityLabel={t(
                        'components.dictationSetupSheet.useModel',
                        'Use {{model}}',
                        { model: model.label }
                      )}
                      variant="secondary"
                      size="sm"
                      disabled={rowBusy}
                      onPress={() => void handleUseModel(model)}
                    />
                  ) : action === 'downloading' ? (
                    <Spinner />
                  ) : (
                    <Button
                      label={t('components.dictationSetupSheet.download', 'Download')}
                      accessibilityLabel={t(
                        'components.dictationSetupSheet.downloadModel',
                        'Download {{model}}',
                        { model: model.label }
                      )}
                      icon={Download}
                      variant="secondary"
                      size="sm"
                      loading={rowBusy}
                      disabled={rowBusy}
                      onPress={() => void handleDownload(model)}
                    />
                  )}
                </View>
              )
            })}
          </>
        )}
        {error && 'kind' in error && error.kind === 'host-update' ? (
          <HostUpdateNotice
            variant="row"
            feature={t(
              'components.dictationSetupSheet.hostUpdateFeature',
              'Voice dictation needs a newer version.'
            )}
          />
        ) : error ? (
          <Text variant="footnote" tone="danger" className="px-4 pt-3">
            {setupErrorMessage(error, t)}
          </Text>
        ) : null}
      </View>
    </Sheet>
  )
}
