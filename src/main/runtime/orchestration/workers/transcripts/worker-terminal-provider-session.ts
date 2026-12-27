import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExactWorkerProviderSession } from '../../../../../shared/orchestration/workers/orchestration-worker-output'
import type { PaneLaunchConfigOf } from '../../../terminal/stop/hook-status-resume-records'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { selectExactWorkerProviderSession } from './worker-provider-session'

export type WorkerTerminalProviderSessionHost = {
  getPaneKey(handle: string): string | null
  getProcessIncarnation(handle: string): string | null
  /** Throws for a handle with no terminal to ask. */
  getPtyId(handle: string): string
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getWslDistro(ptyId: string): string | undefined
  getLaunchStatement: PaneLaunchConfigOf
  getPaneStatuses(paneKey: string): readonly AgentStatusIpcPayload[]
}

/** The provider conversation a worker's own terminal process reported, never a predecessor's. */
export class WorkerTerminalProviderSession {
  constructor(private readonly host: WorkerTerminalProviderSessionHost) {}

  getExact(handle: string, observedAfter: number): ExactWorkerProviderSession | null {
    const paneKey = this.host.getPaneKey(handle)
    const processIncarnation = this.host.getProcessIncarnation(handle)
    if (!paneKey || !processIncarnation) {
      return null
    }
    let connectionId: string | null | undefined
    let launchToken: string | null | undefined
    let wslDistro: string | undefined
    let pty: RuntimePtyWorktreeRecord | undefined
    try {
      const ptyId = this.host.getPtyId(handle)
      pty = this.host.getPty(ptyId)
      connectionId = pty?.connectionId ?? null
      launchToken = pty?.launchToken ?? null
      // A WSL pane's PTY is local, so its hook events only match once the distro is supplied.
      wslDistro = pty?.connectionId
        ? undefined
        : (this.host.getWslDistro(ptyId) ?? pty?.wslDistro ?? undefined)
    } catch {
      // Exact worker validation rejects this in production; test/legacy providers may not expose PTY metadata.
    }
    const session = selectExactWorkerProviderSession({
      paneKey,
      processIncarnation,
      connectionId,
      launchToken,
      wslDistro,
      observedAfter,
      statuses: this.host.getPaneStatuses(paneKey)
    })
    const launchConfig =
      session &&
      this.host.getLaunchStatement(paneKey, {
        agentType: session.agent,
        providerSession: session.providerSession
      })
    return session && launchConfig ? { ...session, launchConfig } : session
  }
}
