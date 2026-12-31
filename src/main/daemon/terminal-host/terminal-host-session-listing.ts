import { openCodeTerminalProfileId } from '../../pty/opencode-terminal-profile'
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

const wslGuestRoots = new WeakMap<Session, WslGuestRoot>()

/** A WSL session's guest root shell, as its own launch output reported it. */
export function recordSessionWslGuestRoot(session: Session, root: WslGuestRoot): void {
  wslGuestRoots.set(session, root)
}

function describeLiveSession(
  session: Session,
  agentSessionOwners: ClaimedAgentPtyOwnerRegistry
): SessionInfo {
  const size = session.getAppliedSize()
  const paneKey = spawnPaneKeys.get(session)
  const wslGuestRoot = wslGuestRoots.get(session)
  const foregroundProcess = session.getForegroundProcess({ cachedOnly: true })
  const diagnostics = session.getEmulatorDiagnostics()
  const openCodeProfileId = openCodeTerminalProfileId(session)
  const info: SessionInfo = {
    sessionId: session.sessionId,
    incarnationId: session.incarnationId,
    // Terminating sessions still count as live but must not be adopted or restored.
    state: session.isTerminating ? 'exiting' : session.state,
    shellState: session.shellState,
    isAlive: true,
    wslDistro: session.wslDistro,
    pid: session.pid,
    cwd: session.getCwd(),
    cols: size?.cols ?? 0,
    rows: size?.rows ?? 0,
    createdAt: 0,
    agentSessionOwners: agentSessionOwners.listForPty(session.sessionId)
  }
  if (foregroundProcess) {
    info.foregroundProcess = foregroundProcess
  }
  if (openCodeProfileId) {
    info.openCodeProfileId = openCodeProfileId
  }
  if (session.terminalHandle) {
    info.terminalHandle = session.terminalHandle
  }
  if (paneKey) {
    info.paneKey = paneKey
  }
  if (wslGuestRoot) {
    info.wslGuestRoot = wslGuestRoot
  }
  if (diagnostics.emulatorState !== 'disposed') {
    info.emulatorState = diagnostics.emulatorState
    if (diagnostics.suspendedBytes > 0) {
      info.suspendedBytes = diagnostics.suspendedBytes
    }
  }
  return info
}

export function listLiveTerminalHostSessions(
  sessions: ReadonlyMap<string, Session>,
  agentSessionOwners: ClaimedAgentPtyOwnerRegistry,
  /** A targeted read: only these sessions are described, in the order an untargeted read lists them. */
  sessionIds?: readonly string[]
): SessionInfo[] {
  const result: SessionInfo[] = []
  if (sessionIds !== undefined && sessionIds.length === 1) {
    const id = sessionIds[0]!
    const session = sessions.get(id)
    if (session?.isAlive && session.sessionId === id) {
      result.push(describeLiveSession(session, agentSessionOwners))
    }
    return result
  }
  const wanted = sessionIds && new Set(sessionIds)
  // One named session is looked up; several are picked out of the walk, which keeps their order.
  if (wanted?.size === 1) {
    for (const id of wanted) {
      const session = sessions.get(id)
      if (session?.isAlive && session.sessionId === id) {
        result.push(describeLiveSession(session, agentSessionOwners))
      }
      return result
    }
  }
  for (const session of sessions.values()) {
    if (!session.isAlive || (wanted && !wanted.has(session.sessionId))) {
      continue
    }
    result.push(describeLiveSession(session, agentSessionOwners))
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
