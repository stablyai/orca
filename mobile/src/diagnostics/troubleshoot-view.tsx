import type { ReactNode } from 'react'
import { View, ScrollView, ActivityIndicator, Text, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { CheckCircle2, RefreshCw, XCircle, AlertTriangle } from 'lucide-react-native'
import { spacing } from '../theme/mobile-theme'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { troubleshootCommonIssues } from './troubleshoot-common-issues'
import { troubleshootScreenStylesSheet } from './troubleshoot-screen-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  SettingsNavBar,
  SettingsSection,
  settingsScreenStylesSheet
} from '../settings/settings-screen-frame'
import { LIST_LEADING_INSET, ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { AutoHeight, Presence } from '../components/motion/AutoHeight'
import { MobileNativeChatControlSwap } from '../session/native-chat/input/mobile-native-chat-control-swap'
import type { CheckOutcome } from './computer-check'

export type DiagnosticStatus = 'idle' | 'running' | 'done'

export type CheckResult = Omit<CheckOutcome, 'status'> & {
  id: string
  label: string
  status: CheckOutcome['status'] | 'pending'
}

function StatusIcon({ status }: { status: CheckResult['status'] }) {
  const colors = useMobileColors()
  switch (status) {
    case 'pending':
      return <ActivityIndicator size="small" color={colors.textSecondary} />
    case 'pass':
      return <CheckCircle2 size={18} color={colors.statusGreen} />
    case 'fail':
      return <XCircle size={18} color={colors.statusRed} />
    case 'warn':
      return <AlertTriangle size={18} color={colors.textMuted} />
  }
}

export function TroubleshootView({
  rootRef,
  diagnosticStatus,
  checks,
  hostEndpoints,
  runDiagnostics,
  onBack,
  onConnectionLog,
  onIssue,
  developerRow
}: {
  rootRef?: (node: HostInstance | null) => void
  diagnosticStatus: DiagnosticStatus
  checks: CheckResult[]
  hostEndpoints: readonly string[]
  runDiagnostics: () => void
  onBack: () => void
  onConnectionLog: () => void
  /** Opens a common issue's own page of steps. */
  onIssue: (id: string) => void
  /** Developer and shell rows the route fills in. */
  developerRow?: ReactNode
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(troubleshootScreenStylesSheet)
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const problems = checks.filter((check) => check.status === 'fail').length
  const summary =
    diagnosticStatus === 'running'
      ? t('settings.appUpdateSettingsRows.checking', 'Checking…')
      : problems === 0
        ? t('diagnostics.troubleshootView.allGood', 'All good')
        : problems === 1
          ? t('diagnostics.troubleshootView.problems_one', '{{count}} problem', { count: problems })
          : t('diagnostics.troubleshootView.problems_other', '{{count}} problems', {
              count: problems
            })
  const running = diagnosticStatus === 'running'
  return (
    <View ref={rootRef} style={[settingsScreenStyles.container, { paddingTop: insets.top }]}>
      <SettingsNavBar
        title={t('diagnostics.troubleshootView.title', 'Troubleshooting')}
        onBack={onBack}
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          settingsScreenStyles.scrollContent,
          { paddingBottom: insets.bottom + spacing.xl }
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Presence>
          {diagnosticStatus === 'idle' ? null : <SectionHeader first title={summary} />}
        </Presence>
        <SettingsSection first separatorInset={LIST_LEADING_INSET}>
          {checks.length > 0 ? (
            <AutoHeight key="checks" startCollapsed>
              <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.checks}>
                {checks.map((check) => (
                  <ListRow
                    key={check.id}
                    title={check.label}
                    subtitle={check.detail}
                    subtitleColor={check.status === 'fail' ? colors.statusRed : undefined}
                    detail={
                      check.nextStep ? <Text style={styles.nextStep}>{check.nextStep}</Text> : null
                    }
                    leadingAlign={check.nextStep ? 'firstLine' : 'center'}
                    leading={
                      <MobileNativeChatControlSwap icon swapKey={check.status}>
                        <StatusIcon status={check.status} />
                      </MobileNativeChatControlSwap>
                    }
                  />
                ))}
              </ListGroup>
            </AutoHeight>
          ) : null}
          <ListRow
            key="run"
            title={
              diagnosticStatus === 'idle'
                ? t('diagnostics.troubleshootView.runCheck', 'Run check')
                : t('diagnostics.troubleshootView.checkAgain', 'Check again')
            }
            accent
            busy={running}
            testID="diagnostics-run"
            leading={<RefreshCw size={18} color={colors.accentBlue} strokeWidth={2.2} />}
            accessory={
              running ? <ActivityIndicator size="small" color={colors.textSecondary} /> : undefined
            }
            onPress={runDiagnostics}
          />
        </SettingsSection>

        <SettingsSection>
          <ListRow
            key="log"
            title={t('diagnostics.troubleshootView.connectionLog', 'Connection log')}
            navigates
            onPress={onConnectionLog}
          />
        </SettingsSection>

        {developerRow}

        <SettingsSection title={t('diagnostics.troubleshootView.commonIssues', 'Common issues')}>
          {troubleshootCommonIssues(t, hostEndpoints).map((issue) => (
            <ListRow
              key={issue.id}
              title={issue.title}
              navigates
              onPress={() => onIssue(issue.id)}
            />
          ))}
        </SettingsSection>
      </ScrollView>
    </View>
  )
}
