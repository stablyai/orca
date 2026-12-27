import {
  isAgentSessionOwnerBinding,
  type AgentSessionOwnerBinding
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { MAX_CLAIMED_AGENT_PTY_OWNER_ENTRIES } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { cloneAgentSessionOwnerBinding } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import { isMissingWindowsNamedPipeError } from '../../endpoint/identity/daemon-endpoint-errors'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import { remainingDaemonRequestTimeoutMs } from '../../launch/daemon-request-deadline'
import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  countLiveDaemonSessions,
  type ListSessionsResult
} from '../../protocol/daemon-rpc-contract'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { captureProviderRelayInventory } from '../../../provider-relay/provider-relay-ownership'
import { PtyProcessListAdmission } from '../../../providers/pty/process-list-admission'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'

const MAX_TARGET_ID_CHARS = 64 * 1024

type SessionInventoryParts = {
  client: Pick<
    DaemonClient,
    'getDaemonIdentity' | 'isConnected' | 'legacyReleaseListeners' | 'request'
  >
  sessions: Pick<DaemonPtySessions, 'initialCwds' | 'inventory'>
  audit: Pick<
    DaemonPtyIdentityAudit,
    'isRetiredEndpointTokenMissing' | 'observeAuditFailure' | 'observeInventoryAnswered'
  >
  respawn: Pick<DaemonPtyDaemonRespawn, 'withDaemonRetry'>
  ensureConnected: (deadlineMs?: number) => Promise<void>
  /** Whether a daemon that did not answer handed its terminals over and left, so it holds none. */
  hasHandedOver?: () => Promise<boolean>
}

/** Lists the daemon's sessions, and keeps this adapter's own record in step with each full answer. */
export class DaemonPtySessionInventory {
  constructor(private readonly parts: SessionInventoryParts) {}

  hasProvenWslPty(id: string, expectedIncarnationId?: string): boolean {
    return (
      this.parts.client.isConnected() &&
      this.parts.sessions.inventory.hasProvenWslPty(id, expectedIncarnationId)
    )
  }

  async listProcesses(opts?: {
    deadlineMs?: number
    ptyIds?: readonly string[]
    targetOwnerOnly?: boolean
  }): Promise<PtyProcessInfo[]> {
    try {
      // Retry connect and inventory together; reconcile only once after both succeed.
      // Share the teardown deadline so handshake cannot consume a fresh budget before inventory.
      return await this.parts.respawn.withDaemonRetry(async () => {
        await this.parts.ensureConnected(opts?.deadlineMs)
        // A target read skips unrelated rows and never reconciles them as absent,
        // so it takes no snapshot of every terminal this adapter owns.
        const requested = opts?.targetOwnerOnly && opts.ptyIds ? new Set(opts.ptyIds) : undefined
        const inventory = requested ? null : this.parts.sessions.inventory.begin()
        try {
          const target = requested && [...requested]
          const result = await this.parts.client.request<ListSessionsResult>(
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
              cwd: session.cwd ?? this.parts.sessions.initialCwds.get(session.sessionId) ?? '',
              // The listing carries no title; attach seeds the live one from the daemon snapshot.
              title: '',
              ...(session.foregroundProcess
                ? { foregroundProcess: session.foregroundProcess }
                : {}),
              ...(worktreeId ? { worktreeId } : {}),
              ...(session.terminalHandle ? { terminalHandle: session.terminalHandle } : {}),
              ...(session.openCodeProfileId
                ? { openCodeProfileId: session.openCodeProfileId }
                : {}),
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
            this.parts.sessions.inventory.commit(inventory, aliveSessionIds, wslIncarnations)
            this.parts.audit.observeInventoryAnswered()
          }
          return processes
        } finally {
          if (inventory) {
            this.parts.sessions.inventory.end(inventory)
          }
        }
      })
    } catch (error) {
      const missingAuthenticatedToken = this.parts.audit.isRetiredEndpointTokenMissing()
      const missingNamedPipe = isMissingWindowsNamedPipeError(error)
      this.parts.audit.observeAuditFailure(
        missingAuthenticatedToken
          ? 'token_missing_after_authenticated_disconnect'
          : 'inventory_failed',
        [
          ...(missingAuthenticatedToken ? (['token_file'] as const) : []),
          ...(missingNamedPipe ? (['windows_named_pipe'] as const) : [])
        ],
        missingNamedPipe ? 'windows_named_pipe_missing' : undefined
      )
      if (this.parts.hasHandedOver && (await this.parts.hasHandedOver())) {
        this.parts.client.legacyReleaseListeners.forEach((notify) => notify(false))
        return []
      }
      throw error
    }
  }

  private validatedAgentSessionOwners(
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

  /** Live sessions plus the chat relays a restart would also end (zero on daemons before them). */
  async listSessionsAndRelays(options?: { deadlineMs: number; signal?: AbortSignal }): Promise<{
    sessions: SessionInfo[]
    liveRelays: number
    outstandingRelays?: number
    relayCountReported?: true
    identity: DaemonEndpointIdentity | null
  }> {
    await this.parts.ensureConnected(options?.deadlineMs)
    const identity = this.parts.client.getDaemonIdentity()
    const settleRelays =
      options && identity?.launchNonce ? captureProviderRelayInventory(identity.launchNonce) : null
    const result = await this.parts.client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      remainingDaemonRequestTimeoutMs(options?.deadlineMs),
      options?.signal
    )
    if (
      options &&
      (!this.parts.client.isConnected() ||
        identity?.launchNonce !== this.parts.client.getDaemonIdentity()?.launchNonce)
    ) {
      throw new Error('Daemon changed during session inventory')
    }
    const sessions = result.sessions
      .filter((s) => s.isAlive)
      .map((session) => ({
        ...session,
        ...this.validatedAgentSessionOwners(session.agentSessionOwners)
      }))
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
}
