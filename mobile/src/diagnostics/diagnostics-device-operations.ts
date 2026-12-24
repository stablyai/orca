import type { ConnectionDiagnosticsSubmissionResult } from './connection-diagnostics-submission'

export interface DiagnosticsDeviceOperations {
  report(): Promise<string>
  submit(incidentId: string): Promise<ConnectionDiagnosticsSubmissionResult | null>
}
