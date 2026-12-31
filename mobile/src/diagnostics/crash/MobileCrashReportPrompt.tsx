import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Platform, Pressable, ScrollView, Text, View } from 'react-native'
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
import { currentAppStateStatus } from '../../platform/app-state-status'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { pressedStyle, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  importNativeCrashes,
  mobileCrashStore,
  settleHeldPageCrashes,
  submitMobileCrashReport
} from './mobile-crash-capture'
import {
  formatMobileCrashReportText,
  isContainedMobileCrash,
  type MobileCrashReport
} from './mobile-crash-report'

/** Asks once about each saved crash, as the desktop's crash dialog does; nothing is sent without the tap. */
export function MobileCrashReportPrompt() {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const insets = useSafeAreaInsets()
  const toast = useTransientToast()
  const [report, setReport] = useState<MobileCrashReport | null>(null)
  const [visible, setVisible] = useState(false)
  const [notes, setNotes] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)

  // Each report is offered once per launch, one sheet at a time.
  const asked = useRef(new Set<string>())
  const open = useRef(false)
  // A failed send leaves its report for the next launch, whatever closes the sheet.
  const keptForRetry = useRef(false)
  // A sheet closed during a send hides at once; the send's answer then settles the report.
  const sendInFlight = useRef(false)
  const closedDuringSend = useRef(false)
  const askNext = useCallback((): void => {
    try {
      // A launch in the background (a push, on iOS) shows no sheet; ask when someone is looking.
      if (currentAppStateStatus() !== 'active') {
        return
      }
      // One a failed send kept is not offered twice in a launch, and must not hold back the others.
      const next = mobileCrashStore.pending().find((saved) => !asked.current.has(saved.id))
      if (!next || open.current || sendInFlight.current) {
        return
      }
      asked.current.add(next.id)
      open.current = true
      keptForRetry.current = false
      setReport(next)
      setNotes('')
      setDetailsOpen(false)
      setFailed(false)
      setVisible(true)
    } catch (failure) {
      // This sits outside every error boundary; a prompt that cannot open must not take the app with it.
      console.warn('[crash-report] could not offer a saved report', failure)
    }
  }, [])

  useEffect(() => {
    // A hold left by an earlier launch is a fault its page recovered from.
    settleHeldPageCrashes(false)
    importNativeCrashes()
    askNext()
    const unsubscribe = mobileCrashStore.subscribe(askNext)
    const appState = AppState.addEventListener('change', () => {
      // iOS delivers a crash's diagnostics some time after launch; look again when the app comes forward.
      if (Platform.OS === 'ios' && currentAppStateStatus() === 'active') {
        importNativeCrashes()
      }
      askNext()
    })
    return () => {
      unsubscribe()
      appState.remove()
    }
  }, [askNext])

  const contained = report ? isContainedMobileCrash(report) : false

  // Asked once: a report the user closed the sheet on does not come back at the next launch.
  const close = (): void => {
    if (sendInFlight.current) {
      closedDuringSend.current = true
      open.current = false
      setVisible(false)
      return
    }
    if (report && !keptForRetry.current) {
      mobileCrashStore.dismiss(report.id)
    }
    open.current = false
    setVisible(false)
  }

  // The answer is no, even to a report a failed send had kept for the next launch.
  const dontSend = (): void => {
    keptForRetry.current = false
    close()
  }

  const send = (): void => {
    if (!report || sendInFlight.current) {
      return
    }
    sendInFlight.current = true
    closedDuringSend.current = false
    setSending(true)
    setFailed(false)
    void submitMobileCrashReport(report, notes)
      .catch(() => ({ ok: false as const }))
      .then((result) => {
        sendInFlight.current = false
        setSending(false)
        if (closedDuringSend.current) {
          // Closed mid-send: a failed report stays for the next launch, a sent one is done.
          closedDuringSend.current = false
          if (result.ok) {
            mobileCrashStore.markSent(report.id)
            toast.showToast(t('crashReport.sent', 'Crash report sent.'))
          }
          askNext()
          return
        }
        if (!result.ok) {
          // Kept for the next launch, when the phone may be back online.
          keptForRetry.current = true
          setFailed(true)
          return
        }
        mobileCrashStore.markSent(report.id)
        close()
        toast.showToast(t('crashReport.sent', 'Crash report sent.'))
      })
  }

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
