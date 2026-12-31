import type {
  ConnectionDiagnosticsSubmission,
  ConnectionDiagnosticsSubmissionResult
} from './connection-diagnostics-submission'

export interface DiagnosticsDeviceOperations {
  report(): Promise<ConnectionDiagnosticsSubmission>
  submit(
    submission: ConnectionDiagnosticsSubmission
  ): Promise<ConnectionDiagnosticsSubmissionResult>
}
