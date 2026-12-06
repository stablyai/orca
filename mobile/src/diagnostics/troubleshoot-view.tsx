import type { ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { CheckCircle2, RefreshCw, XCircle, AlertTriangle } from 'lucide-react-native'
import { troubleshootCommonIssues } from './troubleshoot-common-issues'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsScreen, SettingsSection } from '../settings/settings-screen-frame'
import { LIST_LEADING_INSET, ListRow as StatusListRow } from '../components/list/ListGroup'
import { Icon } from '../ui/icon'
import { ListRow } from '../ui/components/ListRow'
import { Spinner } from '../ui/components/Progress'
import { useUiColors } from '../ui/theme/use-ui-colors'
export type DiagnosticStatus = 'idle' | 'running' | 'done'

export type CheckResult = {
  label: string
  status: 'pass' | 'fail' | 'warn'
  detail: string
}

function StatusIcon({ status }: { status: CheckResult['status'] }) {
  const colors = useUiColors()
  switch (status) {
    case 'pass':
      return <Icon icon={CheckCircle2} size={20} color={colors.successText} />
    case 'fail':
      return <Icon icon={XCircle} size={20} color={colors.dangerText} />
    case 'warn':
      return <Icon icon={AlertTriangle} size={20} color={colors.mutedForeground} />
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const problems = checks.filter((check) => check.status === 'fail').length
  const summary =
    diagnosticStatus !== 'done'
      ? undefined
      : problems === 0
        ? t('diagnostics.troubleshootView.allGood', 'All good')
        : problems === 1
          ? t('diagnostics.troubleshootView.problems_one', '{{count}} problem', { count: problems })
          : t('diagnostics.troubleshootView.problems_other', '{{count}} problems', {
              count: problems
            })
  const running = diagnosticStatus === 'running'
  return (
    <SettingsScreen
      rootRef={rootRef}
      title={t('diagnostics.troubleshootView.title', 'Troubleshooting')}
      onBack={onBack}
    >
      <SettingsSection title={summary} separatorInset={LIST_LEADING_INSET}>
        {checks.map((check) => (
          // The old row: a failed check's detail turns red, which Paper's ListRow can't.
          <StatusListRow
            key={check.label}
            title={check.label}
            subtitle={check.detail}
            subtitleColor={check.status === 'fail' ? colors.dangerText : undefined}
            leading={<StatusIcon status={check.status} />}
          />
        ))}
        <ListRow
          key="run"
          title={
            diagnosticStatus === 'idle'
              ? t('diagnostics.troubleshootView.runCheck', 'Run check')
              : t('diagnostics.troubleshootView.checkAgain', 'Check again')
          }
          tone="action"
          testID="diagnostics-run"
          leading={{ kind: 'icon', icon: RefreshCw }}
          trailing={running ? <Spinner /> : undefined}
          // Ignores taps while the check runs, without dimming the row.
          onPress={running ? undefined : runDiagnostics}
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
          <ListRow key={issue.id} title={issue.title} navigates onPress={() => onIssue(issue.id)} />
        ))}
      </SettingsSection>
    </SettingsScreen>
  )
}
