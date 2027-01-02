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
import { useMobileDictationSetup } from './use-mobile-dictation-setup'
import { cloudModelNeedsKey, cloudModelServiceLabel } from '../dictation-cloud-model'
import {
  dictationModelLabel,
  dictationModelRowAction,
  isModelInFlight,
  type MobileSpeechModel
} from '../mobile-dictation-setup'
import { dictationSheetErrorMessage } from './dictation-setup-error'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'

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
    model.provider === 'openai'
      ? cloudModelServiceLabel(model.id)
      : formatSize(model.sizeBytes, t, locale)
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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { setup, error, busy, changeConfig, handleDownload } = useMobileDictationSetup(
    visible,
    client,
    onReady
  )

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
          error ? null : (
            <WaitSpinner style={styles.loading} />
          )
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
              const rowBusy = busy.has(model.id)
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
                    <Text style={styles.modelStateText}>{cloudModelNeedsKey(model.id, t)}</Text>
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
