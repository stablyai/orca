import { Pressable, ScrollView, Text, View } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { groupFieldStylesSheet } from '../../components/composer-input/composer-input-styles'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../components/sheets/SheetSecondaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { pressedStyle, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatMobileCrashReportText, isContainedMobileCrash } from './mobile-crash-report'
import { useCrashReportOffer } from './use-crash-report-offer'

/** Asks once about each saved crash, as the desktop's crash dialog does; nothing is sent without the tap. */
export function MobileCrashReportPrompt() {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const insets = useSafeAreaInsets()
  const toast = useTransientToast()
  const {
    report,
    visible,
    notes,
    setNotes,
    detailsOpen,
    setDetailsOpen,
    sending,
    failed,
    askNext,
    close,
    dontSend,
    send
  } = useCrashReportOffer(() => toast.showToast(t('crashReport.sent', 'Crash report sent.')))
  const contained = report ? isContainedMobileCrash(report) : false

  return (
    <>
      <BottomDrawer
        visible={visible}
        onClose={close}
        onAfterClose={askNext}
        // A failed send already keeps the report for the next launch.
        dismissible={!sending && (failed || !notes.trim())}
      >
        {report ? (
          <View>
            <SheetHeader
              title={
                contained
                  ? t('crashReport.uiErrorTitle', 'Orca hit a recoverable UI error')
                  : t('crashReport.closedTitle', 'Orca closed unexpectedly')
              }
            />
            <SettingsNote>
              {contained
                ? t(
                    'crashReport.uiErrorDescription',
                    'Send a privacy-safe diagnostic report to help us understand the failed UI surface.'
                  )
                : t('crashReport.closedSummary', 'Send a privacy-safe report so we can fix it.')}
            </SettingsNote>
            <MessageBox
              value={notes}
              onChangeText={setNotes}
              editable={!sending}
              placeholder={
                contained
                  ? t(
                      'crashReport.uiErrorNotesPlaceholder',
                      'Optional: what were you doing before this UI error?'
                    )
                  : t('crashReport.closedNotesQuestion', 'What were you doing? (optional)')
              }
              style={groupFieldStyles.underHeader}
            />
            {failed ? (
              <SettingsNote error>
                {t(
                  'crashReport.notSent',
                  'Crash report wasn’t sent. Check your connection and try again.'
                )}
              </SettingsNote>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: detailsOpen }}
              style={({ pressed }) => [styles.detailsToggle, pressed && pressedStyle]}
              onPress={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? (
                <ChevronDown size={15} color={colors.textSecondary} />
              ) : (
                <ChevronRight size={15} color={colors.textSecondary} />
              )}
              <Text style={styles.detailsLabel}>{t('crashReport.details', 'Details')}</Text>
            </Pressable>
            {detailsOpen ? (
              <ScrollView style={styles.detailsBox} nestedScrollEnabled>
                <Text selectable style={styles.detailsText}>
                  {formatMobileCrashReportText(report, notes)}
                </Text>
              </ScrollView>
            ) : null}
            {/* The two answers at the foot, as the desktop's dialog has them; a header has no room for the words. */}
            <View style={styles.foot}>
              <SheetPrimaryButton
                label={t('crashReport.sendReport', 'Send report')}
                onPress={send}
                busy={sending}
              />
              <SheetSecondaryButton
                label={t('crashReport.dontSend', 'Don’t send')}
                onPress={dontSend}
                disabled={sending}
              />
            </View>
          </View>
        ) : null}
      </BottomDrawer>
      <TransientToast message={toast.message} bottomInset={insets.bottom} />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  foot: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  detailsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.lg
  },
  detailsLabel: { fontSize: typography.metaSize, color: colors.textSecondary },
  detailsBox: {
    maxHeight: 220,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.sheetGroup
  },
  detailsText: {
    fontSize: typography.metaSize,
    fontFamily: typography.monoFamily,
    color: colors.textPrimary
  }
}))
