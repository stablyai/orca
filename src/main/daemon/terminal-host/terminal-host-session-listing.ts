import { codexSessionHandoverIdentity } from './terminal-host-codex-handover'
import type { ClaimedAgentPtyOwnerRegistry } from '../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import type { Session } from '../sessions/session'
import type { SessionInfo } from '../protocol/daemon-session-info'
import type { WslGuestRoot } from '../../../shared/shell/wsl/wsl-guest-root-marker'

// Why a side table: only the listing reads it, and Session is at its max-lines cap.
const spawnPaneKeys = new WeakMap<Session, string>()

/** Records the ORCA_PANE_KEY a session was spawned with; reattaching never rewrites it. */
export function recordSessionSpawnPaneKey(session: Session, paneKey: string | undefined): void {
  if (paneKey) {
    spawnPaneKeys.set(session, paneKey)
  }
}

export function getSessionSpawnPaneKey(session: Session): string | null {
  return spawnPaneKeys.get(session) ?? null
}

const wslGuestRoots = new WeakMap<Session, WslGuestRoot>()

/** A WSL session's guest root shell, as its own launch output reported it. */
export function recordSessionWslGuestRoot(session: Session, root: WslGuestRoot): void {
  wslGuestRoots.set(session, root)
}

export function listLiveTerminalHostSessions(
  sessions: ReadonlyMap<string, Session>,
  agentSessionOwners: ClaimedAgentPtyOwnerRegistry,
  /** A targeted read: only these sessions are described, in the order an untargeted read lists them. */
  sessionIds?: readonly string[]
): SessionInfo[] {
  const result: SessionInfo[] = []
  const wanted = sessionIds && new Set(sessionIds)
  // One named session is looked up; several are picked out of the walk, which keeps their order.
  const listed = wanted?.size === 1 ? [...wanted].map((id) => sessions.get(id)) : sessions.values()
  for (const session of listed) {
    if (!session?.isAlive || (wanted && !wanted.has(session.sessionId))) {
      continue
    }
    const size = session.getAppliedSize()
    const paneKey = spawnPaneKeys.get(session)
    const wslGuestRoot = wslGuestRoots.get(session)
    const foregroundProcess = session.getForegroundProcess({ cachedOnly: true })
    const diagnostics = session.getEmulatorDiagnostics()
    result.push({
      sessionId: session.sessionId,
      ...(foregroundProcess ? { foregroundProcess } : {}),
      incarnationId: session.incarnationId,
      // Terminating sessions still count as live but must not be adopted or restored.
      state: session.isTerminating ? 'exiting' : session.state,
      shellState: session.shellState,
      isAlive: true,
      ...(session.terminalHandle ? { terminalHandle: session.terminalHandle } : {}),
      ...(paneKey ? { paneKey } : {}),
      wslDistro: session.wslDistro,
      ...(wslGuestRoot ? { wslGuestRoot } : {}),
      pid: session.pid,
      cwd: session.getCwd(),
      cols: size?.cols ?? 0,
      rows: size?.rows ?? 0,
      createdAt: 0,
      ...(diagnostics.emulatorState !== 'disposed'
        ? {
            emulatorState: diagnostics.emulatorState,
            ...(diagnostics.suspendedBytes > 0
              ? { suspendedBytes: diagnostics.suspendedBytes }
              : {})
          }
        : {}),
      agentSessionOwners: agentSessionOwners.listForPty(session.sessionId),
      ...(codexSessionHandoverIdentity(session)
        ? { codexSessionIdentity: codexSessionHandoverIdentity(session) }
        : {})
    })
  }
  return result
}

export function hasLiveTerminalHostSessions(sessions: ReadonlyMap<string, Session>): boolean {
  let hasLive = false
  // Read every Session to preserve inventory error order.
  for (const session of sessions.values()) {
    hasLive = session.isAlive || hasLive
  }
  return hasLive
}
