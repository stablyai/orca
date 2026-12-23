import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { Check, Download } from 'lucide-react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import { useDictationSetupPoller } from '../use-dictation-setup-poller'
import {
  cloudModelNeedsKey,
  dictationModelLabel,
  dictationModelRowAction,
  downloadDictationModel,
  DictationHostUpdateError,
  fetchDictationSetup,
  isModelInFlight,
  setDictationConfig,
  type MobileSpeechModel,
  type MobileSpeechSetup
} from '../mobile-dictation-setup'
import {
  dictationSheetErrorMessage,
  remainingDictationError,
  type DictationSetupError
} from './dictation-setup-error'

const POLL_INTERVAL_MS = 1500

type Props = {
  visible: boolean
  client: RpcClient | null
  onClose: () => void
  // Called after the user reaches a ready+enabled state, so the caller can retry.
  onReady?: () => void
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

function newSetupRequests() {
  return { revision: 0, modelRevision: 0, pending: 0, reread: false }
}

// Configure paired computer’s dictation/model from phone; poll while download is in flight.
export function MobileDictationSetupSheet({ visible, client, onClose, onReady }: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const [setup, setSetup] = useState<MobileSpeechSetup | null>(null)
  const [error, setError] = useState<DictationSetupError | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const requests = useRef(newSetupRequests())

  const [last, setLast] = useState({ visible, client })
  if (last.visible !== visible || last.client !== client) {
    setLast({ visible, client })
    if (client !== last.client) {
      setSetup(null)
    }
    if (visible) {
      setError(null)
      setBusy(null)
    }
  }

  useLayoutEffect(
    () => () => {
      requests.current = newSetupRequests()
    },
    [visible, client]
  )

  const refresh = useCallback(async (): Promise<boolean | undefined> => {
    if (!client) {
      return false
    }
    const opening = requests.current
    const { revision, pending } = opening
    opening.reread ||= pending > 0
    const outdated = () =>
      opening !== requests.current || revision !== opening.revision || pending !== opening.pending
    try {
      const next = await fetchDictationSetup(client)
      if (outdated()) {
        return undefined
      }
      setSetup(next)
      setError((failure) => remainingDictationError(failure, next))
      return next.models.some(isModelInFlight)
    } catch (err) {
      if (outdated()) {
        return undefined
      }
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

  async function handleDownload(model: MobileSpeechModel) {
    if (!client) {
      return
    }
    const opening = requests.current
    // The download starts on the computer now; its end is shown, not buzzed.
    triggerSelection()
    setBusy(model.id)
    setError(null)
    try {
      await downloadDictationModel(client, model.id)
      if (opening === requests.current) {
        await refreshSetup()
      }
    } catch (err) {
      if (opening === requests.current) {
        triggerError()
        setError({
          kind: 'download',
          modelId: model.id,
          ...(err instanceof Error ? { message: err.message } : {})
        })
      }
    } finally {
      if (opening === requests.current) {
        setBusy((id) => (id === model.id ? null : id))
      }
    }
  }

  async function changeConfig(enabled: boolean, modelId?: string) {
    if (!client) {
      return
    }
    const opening = requests.current
    const revision = ++opening.revision
    opening.pending++
    if (modelId) {
      opening.modelRevision = revision
      triggerSelection()
      setBusy(modelId)
    }
    setError(null)
    try {
      const next = await setDictationConfig(client, modelId ? { enabled, modelId } : { enabled })
      if (opening === requests.current && opening.revision === revision) {
        setSetup(next)
        setError((failure) => remainingDictationError(failure, next))
        if (modelId) {
          onReady?.()
        }
      }
    } catch (err) {
      if (
        opening === requests.current &&
        (modelId ? opening.modelRevision : opening.revision) === revision
      ) {
        opening.reread = true
        if (modelId) {
          triggerError()
        }
        const kind = modelId ? 'select' : 'update'
        const failure: DictationSetupError = {
          ...(err instanceof Error ? { message: err.message } : { kind }),
          requested: modelId ? { modelId } : { enabled }
        }
        setError((prior) => (prior && 'requested' in prior && prior.requested ? prior : failure))
      }
    } finally {
      opening.pending--
      if (opening === requests.current) {
        if (modelId) {
          setBusy((id) => (id === modelId ? null : id))
        }
        // Replies can arrive out of order. Reconcile once after overlapping changes settle.
        opening.reread ||= revision !== opening.revision
        if (!opening.pending && opening.reread) {
          opening.reread = false
          void refreshSetup()
        }
      }
    }
  }

  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      {/* BottomDrawer already scrolls above keyboard; nested capped ScrollView clipped lower controls. */}
      <View>
        <SheetHeader title={t('components.dictationSetupSheet.title', 'Set up voice dictation')} />
        <Text style={styles.subtitle}>
          {t(
            'components.dictationSetupSheet.description',
            'Download or pick a model and enable dictation on the paired computer — all from here.'
          )}
        </Text>

        {setup === null ? (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.textSecondary} />
          </View>
        ) : (
          <>
            <View style={styles.enableRow}>
              <Text style={styles.enableLabel}>
                {t('components.dictationSetupSheet.enabled', 'Dictation enabled')}
              </Text>
              <MobileSwitch
                accessibilityLabel={t(
                  'components.dictationSetupSheet.enabled',
                  'Dictation enabled'
                )}
                value={setup.enabled === true}
                onValueChange={(v) => void changeConfig(v)}
              />
            </View>

            {setup.models.map((model) => {
              const action = dictationModelRowAction(model, setup.selectedModelId)
              const rowBusy = busy === model.id
              const label = dictationModelLabel(model, t)
              return (
                <View key={model.id} style={styles.modelRow}>
                  <View style={styles.modelInfo}>
                    <View style={styles.modelTitleRow}>
                      <Text style={styles.modelLabel}>{label}</Text>
                      {model.recommended ? (
                        <Text style={styles.recommended}>
                          {t('components.dictationSetupSheet.recommended', 'Recommended')}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={styles.modelMeta}>{modelMetadata(model, t, intlLocale)}</Text>
                  </View>
                  {action === 'needs-api-key' ? (
                    <Text style={styles.modelStateText}>{cloudModelNeedsKey(t)}</Text>
                  ) : action === 'in-use' ? (
                    <View style={styles.selectedTag}>
                      <Check size={14} color={colors.statusGreen} strokeWidth={2.4} />
                      <Text style={styles.selectedText}>
                        {t('components.dictationSetupSheet.inUse', 'In use')}
                      </Text>
                    </View>
                  ) : action === 'use' ? (
                    <Pressable
                      style={({ pressed }) => [
                        styles.actionButton,
                        pressed && styles.actionPressed
                      ]}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      accessibilityLabel={t(
                        'components.dictationSetupSheet.useModel',
                        'Use {{model}}',
                        { model: label }
                      )}
                      accessibilityState={{ disabled: rowBusy }}
                      onPress={() => void changeConfig(true, model.id)}
                    >
                      <Text style={styles.actionText}>
                        {t('components.dictationSetupSheet.use', 'Use')}
                      </Text>
                    </Pressable>
                  ) : action === 'downloading' ? (
                    <ActivityIndicator size="small" color={colors.textSecondary} />
                  ) : (
                    <Pressable
                      style={({ pressed }) => [
                        styles.actionButton,
                        pressed && styles.actionPressed
                      ]}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      accessibilityLabel={t(
                        'components.dictationSetupSheet.downloadModel',
                        'Download {{model}}',
                        { model: label }
                      )}
                      accessibilityState={{ disabled: rowBusy }}
                      onPress={() => void handleDownload(model)}
                    >
                      {rowBusy ? (
                        <ActivityIndicator size="small" color={colors.textSecondary} />
                      ) : (
                        <>
                          <Download size={13} color={colors.textSecondary} strokeWidth={2.2} />
                          <Text style={styles.actionText}>
                            {t('components.dictationSetupSheet.download', 'Download')}
                          </Text>
                        </>
                      )}
                    </Pressable>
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
          <Text style={styles.error}>{dictationSheetErrorMessage(error, t)}</Text>
        ) : null}
      </View>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Under the centred title, as an action sheet's message.
  subtitle: {
    ...type.footnote,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.lg
  },
  loading: { paddingVertical: spacing.xl, alignItems: 'center' },
  enableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    marginBottom: spacing.sm
  },
  enableLabel: { color: colors.textPrimary, fontSize: typography.bodySize },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: spacing.sm
  },
  modelInfo: { flex: 1, minWidth: 0 },
  modelTitleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  modelLabel: { color: colors.textPrimary, fontSize: typography.bodySize },
  recommended: {
    color: colors.statusGreen,
    fontSize: 10,
    fontWeight: '700'
  },
  modelMeta: { color: colors.textMuted, fontSize: typography.metaSize, marginTop: 2 },
  modelStateText: { color: colors.textMuted, fontSize: typography.metaSize, flexShrink: 1 },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.control,
    backgroundColor: colors.sheetGroup
  },
  actionPressed: { opacity: 0.7 },
  actionText: { color: colors.textSecondary, fontSize: typography.metaSize, fontWeight: '600' },
  selectedTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  selectedText: { color: colors.statusGreen, fontSize: typography.metaSize, fontWeight: '600' },
  error: { color: colors.statusRed, fontSize: typography.metaSize, marginTop: spacing.md }
}))
