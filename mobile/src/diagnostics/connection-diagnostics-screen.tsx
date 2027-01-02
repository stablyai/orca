import { useState } from 'react'
import { useTransientToast } from '../components/feedback/TransientToast'
import { ConnectionDiagnosticsView } from './connection-diagnostics-view'
import {
  diagnoseConnection,
  getReportableConnectionIncidentId
} from './connection-diagnostics-analysis'
import {
  getDiagnosticsSubmissionState,
  updateDiagnosticsSubmissionState,
  type DiagnosticsSubmissionState,
  type DiagnosticsSubmissionStates
} from './connection-diagnostics-screen-data'
import type { DiagnosticsDeviceOperations } from './diagnostics-device-operations'
import type {
  ConnectionLogEntry,
  MobileConnectionDiagnosticPath
} from './connection/connection-log-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'

export function ConnectionDiagnosticsScreen({
  device,
  host,
  state,
  reconnectAttempts,
  activePath,
  pendingPath,
  entries,
  writeClipboard,
  onBack,
  hosts,
  onSelectHost
}: {
  device: DiagnosticsDeviceOperations | null
  /** Null only when no host is paired; an empty name or endpoint is still a host. */
  host: { id: string; name: string; endpoint: string } | null
  state: ConnectionState
  reconnectAttempts: number
  activePath?: MobileConnectionDiagnosticPath
  pendingPath?: MobileConnectionDiagnosticPath | null
  entries: readonly ConnectionLogEntry[]
  writeClipboard: (report: string) => Promise<unknown>
  onBack: () => void
  hosts?: readonly { id: string; name: string }[]
  onSelectHost?: (hostId: string) => void
}) {
  const t = useMobileTranslation()
  const { message, action, showToast, showActionToast, dismissToast } = useTransientToast()
  const [submissionStates, setSubmissionStates] = useState<DiagnosticsSubmissionStates>({})

  const diagnosisArgs = host
    ? { endpoint: host.endpoint, state, activePath, pendingPath, entries }
    : null
  const diagnosis = diagnosisArgs ? diagnoseConnection(diagnosisArgs, t) : null
  const incidentId = diagnosisArgs ? getReportableConnectionIncidentId(diagnosisArgs) : null
  const hostId = host?.id ?? null
  const submissionKey = hostId && incidentId ? `${hostId}:${incidentId}` : null
  const submissionState = getDiagnosticsSubmissionState(submissionStates, submissionKey)

  const copyDiagnostics = async () => {
    if (!device) {
      return
    }
    try {
      const { report } = await device.report()
      await writeClipboard(report)
      showToast(t('diagnostics.connectionDiagnosticsView.copied', 'Report copied'))
    } catch {
      triggerError()
      showToast(t('diagnostics.connectionDiagnosticsView.copyFailed', 'Couldn’t copy the report'))
    }
  }

  const sendDiagnostics = async (): Promise<void> => {
    if (!device || !submissionKey) {
      return
    }
    const mark = (next: DiagnosticsSubmissionState | null) =>
      setSubmissionStates((states) => updateDiagnosticsSubmissionState(states, submissionKey, next))
    mark('sending')
    // An older Retry would hold this back, and could send twice.
    dismissToast()
    showToast(t('diagnostics.connectionDiagnosticsView.sending', 'Sending…'))
    const sent = await device
      .report()
      .then((fresh) => device.submit(fresh))
      .then(
        (result) => result.ok,
        () => false
      )
    mark(sent ? 'sent' : null)
    if (sent) {
      showToast(t('diagnostics.connectionDiagnosticsView.sent', 'Report sent to Orca'))
      return
    }
    triggerError()
    showActionToast(
      t('diagnostics.connectionDiagnosticsView.sendFailed', 'Couldn’t send the report'),
      { label: t('common.retry', 'Retry'), onPress: () => void sendDiagnostics() }
    )
  }

  return (
    <ConnectionDiagnosticsView
      hasHost={host !== null}
      hostName={host?.name ?? ''}
      state={state}
      reconnectAttempts={reconnectAttempts}
      entries={entries}
      diagnosis={diagnosis}
      copyDiagnostics={copyDiagnostics}
      submissionState={submissionState}
      sendDiagnostics={sendDiagnostics}
      toast={{ message, action }}
      onBack={onBack}
      hosts={hosts}
      selectedHostId={hostId}
      onSelectHost={onSelectHost}
    />
  )
}
