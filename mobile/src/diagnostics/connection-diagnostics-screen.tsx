import { useCallback, useState } from 'react'
import { ConnectionDiagnosticsView } from './connection-diagnostics-view'
import {
  diagnoseConnection,
  getReportableConnectionIncidentId
} from './connection-diagnostics-analysis'
import {
  getDiagnosticsSubmissionState,
  updateDiagnosticsSubmissionState,
  type DiagnosticsSubmissionStates
} from './connection-diagnostics-screen-data'
import type { DiagnosticsDeviceOperations } from './diagnostics-device-operations'
import type {
  ConnectionLogEntry,
  MobileConnectionDiagnosticPath
} from './connection/connection-log-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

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
  const [copiedScope, setCopiedScope] = useState<{ hostId: string | null } | null>(null)
  const [submissionStates, setSubmissionStates] = useState<DiagnosticsSubmissionStates>({})

  const diagnosisArgs = host
    ? { endpoint: host.endpoint, state, activePath, pendingPath, entries }
    : null
  const diagnosis = diagnosisArgs ? diagnoseConnection(diagnosisArgs, t) : null
  const incidentId = diagnosisArgs ? getReportableConnectionIncidentId(diagnosisArgs) : null
  const hostId = host?.id ?? null
  const submissionKey = hostId && incidentId ? `${hostId}:${incidentId}` : null
  const submissionState = getDiagnosticsSubmissionState(submissionStates, submissionKey)
  const copied = copiedScope !== null && copiedScope.hostId === hostId

  const copyDiagnostics = useCallback(async () => {
    if (!device) {
      return
    }
    const { report } = await device.report()
    await writeClipboard(report)
    setCopiedScope({ hostId })
    setTimeout(
      () => setCopiedScope((current) => (current?.hostId === hostId ? null : current)),
      2000
    )
  }, [device, hostId, writeClipboard])

  const sendDiagnostics = useCallback(async () => {
    if (!device || !hostId || !submissionKey || submissionState === 'sending') {
      return
    }
    const startedKey = submissionKey
    setSubmissionStates((states) => updateDiagnosticsSubmissionState(states, startedKey, 'sending'))
    const fresh = await device.report()
    if (`${hostId}:${fresh.incidentId ?? ''}` !== startedKey) {
      setSubmissionStates((states) => updateDiagnosticsSubmissionState(states, startedKey, null))
      return
    }
    const result = await device.submit({
      report: fresh.report,
      appVersion: fresh.appVersion,
      platform: fresh.platform
    })
    setSubmissionStates((states) =>
      updateDiagnosticsSubmissionState(states, startedKey, result.ok ? 'sent' : 'failed')
    )
  }, [device, hostId, submissionKey, submissionState])

  return (
    <ConnectionDiagnosticsView
      hasHost={host !== null}
      hostName={host?.name ?? ''}
      state={state}
      reconnectAttempts={reconnectAttempts}
      entries={entries}
      diagnosis={diagnosis}
      copied={copied}
      copyDiagnostics={copyDiagnostics}
      submissionState={submissionState}
      sendDiagnostics={sendDiagnostics}
      onBack={onBack}
      hosts={hosts}
      selectedHostId={hostId}
      onSelectHost={onSelectHost}
    />
  )
}
