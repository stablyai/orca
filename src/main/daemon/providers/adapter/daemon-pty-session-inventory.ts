import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { emitPtyListeners, createPtyExitPayload } from './daemon-pty-listener-emission'
import { basename } from 'node:path'
import { existsSync } from 'node:fs'
import {
  isAgentSessionOwnerBinding,
  type AgentSessionOwnerBinding
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { MAX_CLAIMED_AGENT_PTY_OWNER_ENTRIES } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { cloneAgentSessionOwnerBinding } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import { recordAuthenticatedInventory } from '../../observability/daemon-audit-classifier'
import { isMissingWindowsNamedPipeError } from '../../endpoint/identity/daemon-endpoint-errors'
import { DaemonPtyProcessInspection } from './daemon-pty-process-inspection'
import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import type { ConnectedSessionObservation } from './daemon-pty-inventory-observation'
import { remainingDaemonRequestTimeoutMs } from '../../launch/daemon-request-deadline'
import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  countLiveDaemonSessions,
  type ListSessionsResult
} from '../../protocol/daemon-rpc-contract'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { captureProviderRelayInventory } from '../../../provider-relay/provider-relay-ownership'
import { PtyProcessListAdmission } from '../../../providers/pty/process-list-admission'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'

const MAX_TARGET_ID_CHARS = 64 * 1024

export abstract class DaemonPtySessionInventory extends DaemonPtyProcessInspection {
  hasProvenWslPty(id: string, expectedIncarnationId?: string): boolean {
    return this.client.isConnected() && this.ptyInventory.hasProvenWslPty(id, expectedIncarnationId)
  }

  async listProcesses(opts?: {
    deadlineMs?: number
    ptyIds?: readonly string[]
    targetOwnerOnly?: boolean
  }): Promise<PtyProcessInfo[]> {
    try {
      // Retry connect and inventory together; reconcile only once after both succeed.
      // Share the teardown deadline so handshake cannot consume a fresh budget before inventory.
      return await this.withDaemonRetry(async () => {
        await this.ensureConnected(opts?.deadlineMs)
        // A target read skips unrelated rows and never reconciles them as absent,
        // so it takes no snapshot of every terminal this adapter owns.
        const requested = opts?.targetOwnerOnly && opts.ptyIds ? new Set(opts.ptyIds) : undefined
        const inventory = requested ? null : this.ptyInventory.begin()
        try {
          const target = requested && [...requested]
          const result = await this.client.request<ListSessionsResult>(
            'listSessions',
            // Daemons from earlier builds ignore the target and send every row, filtered below.
            // A target too long to send is not sent: the read costs what it did before.
            target && target.join('').length <= MAX_TARGET_ID_CHARS
              ? { sessionIds: target }
              : undefined,
            remainingDaemonRequestTimeoutMs(opts?.deadlineMs)
          )
          const admission = new PtyProcessListAdmission()
          const processes: PtyProcessInfo[] = []
          const aliveSessionIds = new Map<string, string | undefined>()
          const wslIncarnations =
            inventory && process.platform === 'win32' ? new Map<string, string>() : undefined
          for (const session of result.sessions) {
            if (requested && !requested.has(session.sessionId)) {
              continue
            }
            if (!session.isAlive) {
              continue
            }
            const duplicate = wslIncarnations && aliveSessionIds.has(session.sessionId)
            aliveSessionIds.set(session.sessionId, session.incarnationId)
            const { worktreeId } = parsePtySessionId(session.sessionId)
            const process = admission.admit({
              id: session.sessionId,
              ...(session.incarnationId ? { incarnationId: session.incarnationId } : {}),
              ...(session.pid ? { rootProcessId: session.pid } : {}),
              // Spawn cwd remains authoritative until the daemon reports live cwd.
              cwd: session.cwd ?? this.initialCwds.get(session.sessionId) ?? '',
              // The listing carries no title; attach seeds the live one from the daemon snapshot.
              title: '',
              ...(session.foregroundProcess
                ? { foregroundProcess: session.foregroundProcess }
                : {}),
              ...(worktreeId ? { worktreeId } : {}),
              ...(session.terminalHandle ? { terminalHandle: session.terminalHandle } : {}),
              ...(session.paneKey ? { paneKey: session.paneKey } : {}),
              ...(session.wslDistro !== undefined ? { wslDistro: session.wslDistro } : {}),
              ...(session.wslGuestRoot ? { wslGuestRoot: session.wslGuestRoot } : {}),
              ...(session.state === 'exiting' ? { exiting: true as const } : {}),
              ...this.validatedAgentSessionOwners(session.agentSessionOwners)
            })
            processes.push(process)
            if (wslIncarnations) {
              if (duplicate) {
                wslIncarnations.delete(process.id)
              } else if (process.incarnationId && process.wslDistro?.trim() && !process.exiting) {
                wslIncarnations.set(process.id, process.incarnationId)
              }
            }
          }
          if (inventory) {
            this.ptyInventory.commit(inventory, aliveSessionIds, wslIncarnations)
            this.publishAuditObservation(
              recordAuthenticatedInventory(this.auditContext, this.exactDaemonIncarnation)
            )
          }
          return processes
        } finally {
          if (inventory) {
            this.ptyInventory.end(inventory)
          }
        }
      })
    } catch (error) {
      const missingAuthenticatedToken = this.isRetiredEndpointTokenMissing()
      const missingNamedPipe = isMissingWindowsNamedPipeError(error)
      this.observeAuditFailure(
        missingAuthenticatedToken
          ? 'token_missing_after_authenticated_disconnect'
          : 'inventory_failed',
        this.exactDaemonIncarnation,
        [
          ...(missingAuthenticatedToken ? (['token_file'] as const) : []),
          ...(missingNamedPipe ? (['windows_named_pipe'] as const) : [])
        ],
        missingNamedPipe ? 'windows_named_pipe_missing' : undefined
      )
      throw error
    }
  }

  protected validatedAgentSessionOwners(
    owners: unknown
  ): { agentSessionOwners: AgentSessionOwnerBinding[] } | Record<string, never> {
    if (owners === undefined) {
      return {}
    }
    if (
      !Array.isArray(owners) ||
      owners.length > MAX_CLAIMED_AGENT_PTY_OWNER_ENTRIES ||
      !owners.every((owner) => isAgentSessionOwnerBinding(owner) && owner.phase === 'live')
    ) {
      throw new Error('agent_session_ownership_unknown')
    }
    return owners.length > 0
      ? { agentSessionOwners: owners.map(cloneAgentSessionOwnerBinding) }
      : {}
  }

  // Manage Sessions needs details omitted from the generic listProcesses contract.
  async listSessions(): Promise<SessionInfo[]> {
    return (await this.listSessionsAndRelays()).sessions
  }

  /** Observational recovery must not reconnect, reset adapter state or touch terminal sessions. */
  observeConnectedSessions(signal: AbortSignal): ConnectedSessionObservation {
    signal.throwIfAborted()
    const connectionOrdinal = daemonConnectionOrdinal(this.client)
    if (!this.client.isConnected() || connectionOrdinal === undefined) {
      throw new Error('Daemon connection is unavailable for session inventory')
    }
    const observation = this.ptyInventory.beginReadObservation()
    const isConnectionCurrent = () =>
      this.client.isConnected() && daemonConnectionOrdinal(this.client) === connectionOrdinal
    const dispose = () => {
      this.ptyInventory.end(observation)
      signal.removeEventListener('abort', dispose)
    }
    signal.addEventListener('abort', dispose, { once: true })
    const sessions = (async () => {
      try {
        const result = await this.client.request<ListSessionsResult>(
          'listSessions',
          undefined,
          undefined,
          signal
        )
        if (!isConnectionCurrent()) {
          throw new Error('Daemon changed during session inventory')
        }
        return this.validatedLiveSessions(result.sessions)
      } catch (error) {
        dispose()
        throw error
      }
    })()
    return {
      sessions,
      isCurrent: (session) =>
        !signal.aborted &&
        isConnectionCurrent() &&
        this.ptyInventory.isCurrentObservation(
          observation,
          session.sessionId,
          session.incarnationId
        ),
      dispose
    }
  }

  /** Live sessions plus the chat relays a restart would also end (zero on daemons before them). */
  async listSessionsAndRelays(options?: { deadlineMs: number; signal?: AbortSignal }): Promise<{
    sessions: SessionInfo[]
    liveRelays: number
    outstandingRelays?: number
    relayCountReported?: true
    identity: DaemonEndpointIdentity | null
  }> {
    await this.ensureConnected(options?.deadlineMs)
    const identity = this.client.getDaemonIdentity()
    const settleRelays =
      options && identity?.launchNonce ? captureProviderRelayInventory(identity.launchNonce) : null
    const result = await this.client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      remainingDaemonRequestTimeoutMs(options?.deadlineMs),
      options?.signal
    )
    if (
      options &&
      (!this.client.isConnected() ||
        identity?.launchNonce !== this.client.getDaemonIdentity()?.launchNonce)
    ) {
      throw new Error('Daemon changed during session inventory')
    }
    const sessions = this.validatedLiveSessions(result.sessions)
    const liveRelays = countLiveDaemonSessions({ sessions: [], liveRelays: result.liveRelays })
    const outstanding = result.outstandingRelays
    const validCount = (count: number | undefined): count is number =>
      typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
    if (
      options &&
      ((result.liveRelays !== undefined && !validCount(result.liveRelays)) ||
        (outstanding !== undefined && (!validCount(outstanding) || outstanding > liveRelays)))
    ) {
      throw new Error('Daemon returned an invalid relay count')
    }
    if (result.liveRelays === 0) {
      settleRelays?.()
    }
    return {
      sessions,
      liveRelays,
      identity,
      ...(validCount(outstanding) ? { outstandingRelays: outstanding } : {}),
      ...(!validCount(result.liveRelays) ? {} : { relayCountReported: true })
    }
  }

  getActiveSessionIds(): string[] {
    return [...this.activeSessionIds]
  }

  // Daemon shutdown suppresses exit fanout; notify panes before teardown so they stop writing to dead PTYs.
  fanoutSyntheticExits(
    code: number,
    exit: { replacedByRestart?: true; cause?: TerminalExitCause } = {}
  ): void {
    const ids = [...this.activeSessionIds]
    this.activeSessionIds.clear()
    this.ptyInventory.reset()
    this.sessionsAwaitingDaemonRecovery.clear()
    this.writeRecoveryAttempted = false
    this.dirtySessionVersions.clear()
    this.lastFullCheckpointAt.clear()
    this.sessionsNeedingFullCheckpoint.clear()
    this.sessionsNeedingLiveCheckpoint.clear()
    this.sessionsNeedingContinuityCheckpoint.clear()
    this.overlayDeadlineWarnedSessionIds.clear()
    this.periodicDeadlineWarnedSessionIds.clear()
    this.nonFinalAdmissionDeniedSessionIds.clear()
    this.pausedProducerSessionIds.clear()
    this.producerResumesOwedOnReconnect.clear()
    this.stopCheckpointTimer()
    for (const id of ids) {
      this.coldRestoreCache.delete(id)
      const payload = createPtyExitPayload(id, {
        code,
        incarnationId: this.sessionIncarnations.get(id),
        ...exit
      })
      this.sessionIncarnations.delete(id)
      // Restart teardown clears activeSessionIds up front, so isolate each listener to notify remaining panes.
      emitPtyListeners(this.exitListeners, (listener) => {
        if (!exit.replacedByRestart) {
          listener(payload)
          return
        }
        try {
          listener(payload)
        } catch {
          // Keep restart exit fanout best-effort across remaining listeners and panes.
        }
      })
    }
  }

  async getDefaultShell(): Promise<string> {
    if (process.platform === 'win32') {
      return process.env.COMSPEC || 'powershell.exe'
    }
    return process.env.SHELL || '/bin/zsh'
  }

  async getProfiles(): Promise<{ name: string; path: string }[]> {
    if (process.platform === 'win32') {
      return [
        { name: 'PowerShell', path: 'powershell.exe' },
        { name: 'Command Prompt', path: 'cmd.exe' }
      ]
    }
    const shells = ['/bin/zsh', '/bin/bash', '/bin/sh']
    return shells.filter((s) => existsSync(s)).map((s) => ({ name: basename(s), path: s }))
  }

  private validatedLiveSessions(sessions: SessionInfo[]): SessionInfo[] {
    return sessions
      .filter((session) => session.isAlive)
      .map((session) => ({
        ...session,
        ...this.validatedAgentSessionOwners(session.agentSessionOwners)
      }))
  }
}
