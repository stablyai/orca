import {
  PTY_FOREGROUND_OBSERVATION_PROTOCOL_VERSION,
  COMPLETION_PROCESS_INSPECTION_PROTOCOL_VERSION,
  IDLE_FENCED_TERMINATION_PROTOCOL_VERSION,
  GET_FOREGROUND_PROCESS_PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { PtyProcessInspectionOptions } from '../../../providers/pty/process-inspection'

import {
  type TerminalProcessInspection as PtyProcessInspection,
  clientOnlyUnverifiableInspection
} from '#shared/terminal/pty/lifecycle/terminal-process-inspection'

/** Reads what runs inside a terminal. */
export class DaemonPtyProcessInspection {
  constructor(private readonly client: Pick<DaemonClient, 'protocolVersion' | 'request'>) {}

  // Detached daemon PTYs can host agents; cleanup must not treat every foreground process as an idle shell.
  private hasChildProcessesFromForeground(foregroundProcess: string | null): boolean {
    return foregroundProcess !== null && !isShellProcess(foregroundProcess)
  }

  async hasChildProcesses(id: string): Promise<boolean> {
    if (this.client.protocolVersion < GET_FOREGROUND_PROCESS_PROTOCOL_VERSION) {
      return true
    }
    return this.hasChildProcessesFromForeground(await this.getForegroundProcess(id))
  }

  supportsForegroundObservation(_id: string): boolean {
    return this.client.protocolVersion >= PTY_FOREGROUND_OBSERVATION_PROTOCOL_VERSION
  }

  async inspectProcess(
    id: string,
    options?: PtyProcessInspectionOptions
  ): Promise<PtyProcessInspection> {
    if (
      this.client.protocolVersion < GET_FOREGROUND_PROCESS_PROTOCOL_VERSION ||
      (options?.runningWorkSinceMs !== undefined &&
        this.client.protocolVersion < IDLE_FENCED_TERMINATION_PROTOCOL_VERSION)
    ) {
      return clientOnlyUnverifiableInspection('old_host')
    }
    if (this.client.protocolVersion < COMPLETION_PROCESS_INSPECTION_PROTOCOL_VERSION) {
      // Pre-v27 daemons need client-side inspection; preserve transport errors to avoid false idle completion.
      const { foregroundProcess } = await this.client.request<{
        foregroundProcess: string | null
      }>('getForegroundProcess', { sessionId: id })
      return {
        foregroundProcess,
        hasChildProcesses: this.hasChildProcessesFromForeground(foregroundProcess)
      }
    }
    const inspection = await this.client.request<PtyProcessInspection>(
      'inspectProcess',
      {
        sessionId: id,
        ...(options?.expectedIncarnationId
          ? { expectedIncarnationId: options.expectedIncarnationId }
          : {}),
        ...(options?.foregroundOnly === true ? { foregroundOnly: true } : {}),
        ...(options?.runningWorkSinceMs !== undefined && options.expectedIncarnationId
          ? { runningWorkSinceMs: options.runningWorkSinceMs }
          : {}),
        // Additive: an older daemon ignores it and pays for the full capture.
        ...(options?.steadyState === true ? { steadyState: true } : {}),
        ...(options?.scanChildProcesses === true ? { scanChildProcesses: true } : {}),
        ...(options?.ignoreIdleNestedShells === true ? { ignoreIdleNestedShells: true } : {}),
        ...(options?.jobMembershipOnly === true ? { jobMembershipOnly: true } : {}),
        ...(options?.ignoreDetached === true ? { ignoreDetached: true } : {}),
        ...(options?.includeForegroundCommandLines === true
          ? { includeForegroundCommandLines: true }
          : {})
      },
      options?.runningWorkSinceMs === undefined ? undefined : 1_500,
      options?.signal
    )
    // Surviving pre-fix v67 Windows daemons can still report live shells as idle; fail closed client-side too.
    if (
      process.platform === 'win32' &&
      options?.runningWorkSinceMs !== undefined &&
      inspection.runningWork === 'idle' &&
      inspection.foregroundProcessEvidence?.verdict !== 'exited'
    ) {
      return { ...inspection, runningWork: 'unverifiable' }
    }
    return inspection
  }

  async getForegroundProcess(id: string): Promise<string | null> {
    if (this.client.protocolVersion < GET_FOREGROUND_PROCESS_PROTOCOL_VERSION) {
      return null
    }
    try {
      const result = await this.client.request<{ foregroundProcess: string | null }>(
        'getForegroundProcess',
        { sessionId: id }
      )
      return result.foregroundProcess
    } catch {
      return null
    }
  }

  async confirmForegroundProcess(id: string): Promise<string | null> {
    try {
      const result = await this.client.request<{ foregroundProcess: string | null }>(
        'confirmForegroundProcess',
        { sessionId: id }
      )
      return result.foregroundProcess
    } catch {
      return null
    }
  }

  async confirmShellForeground(id: string): Promise<boolean> {
    try {
      const result = await this.client.request<{ confirmed: boolean }>('confirmShellForeground', {
        sessionId: id
      })
      return result.confirmed === true
    } catch {
      return false
    }
  }

  async confirmMouseTrackingStale(id: string): Promise<boolean> {
    try {
      const result = await this.client.request<{ confirmed: boolean }>(
        'confirmMouseTrackingStale',
        { sessionId: id }
      )
      return result.confirmed === true
    } catch {
      return false
    }
  }
}
