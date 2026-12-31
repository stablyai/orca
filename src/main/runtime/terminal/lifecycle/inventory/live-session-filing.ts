import { worktreeIdsEqual } from '#shared/worktree/id'
import type { PtyProcessInfo } from '../../../../providers/pty/process-info'
import { awaitReattachedTerminalPaint } from '../../input/terminal-command-paint-record'
import type { PtyHost, PtyHostDeps } from '../pty-host-contract'
import type { PtyControllerTerminalIdentity } from '../runtime-pty-controller-contract'
import { LiveSessionWorkspaces, type LiveSessionPlace } from './live-session-workspaces'
import type { PtyCensus } from './pty-census'

/** Files the sessions a listing found running: the handle, the authority and the record each one keeps. */
export class LiveSessionFiling {
  private readonly workspaces: LiveSessionWorkspaces

  constructor(
    private readonly deps: PtyHostDeps,
    private readonly ptyHost: Pick<PtyHost, 'ptyLiveness' | 'mainDaemonAttachments'>,
    private readonly census: PtyCensus,
    private readonly identityByPtyId: ReadonlyMap<string, PtyControllerTerminalIdentity>
  ) {
    this.workspaces = new LiveSessionWorkspaces(deps, census.request)
  }

  file(session: PtyProcessInfo): void {
    // The owning inventory positively observed this PTY, providing host evidence of life.
    this.ptyHost.ptyLiveness.markLive(session.id, this.census.observationWhenAsked)
    const place = this.workspaces.placeOf(session)
    const identity = this.identityByPtyId.get(session.id)
    this.deps.records.providerTerminalHandles.adopt(
      session.id,
      identity?.handle ?? session.terminalHandle,
      identity?.incarnationId ?? session.incarnationId,
      { exactRestoredSurface: Boolean(place.restoredSurface && identity) }
    )
    if (!this.census.isInTarget(place.worktreeId)) {
      this.forgetAuthorityInTarget(session.id)
      return
    }
    this.census.addLiveInTarget(session.id)
    this.deps.orchestration.forgetRestoredAuthority(session.id)
    if (place.worktreeId) {
      this.record(session, place.worktreeId, place, identity)
    }
    // Do not serialize relay probes or let one throw abort inventory cleanup.
    if (this.census.request.options?.refreshForegroundAgents !== false) {
      void this.deps.agents().ptyForegroundAgent.refresh(session.id)
    }
  }

  /** The session turned out to run elsewhere, so the target's receipt for it names no one. */
  private forgetAuthorityInTarget(ptyId: string): void {
    const { orchestration } = this.deps
    const receipt = orchestration.restoredAuthorityOf(ptyId)
    const target = this.census.request.targetWorktreeId
    if (receipt && target && worktreeIdsEqual(receipt.worktreeId, target)) {
      orchestration.forgetRestoredAuthority(ptyId)
    }
  }

  private record(
    session: PtyProcessInfo,
    worktreeId: string,
    { worktreeInferredFromCwd, restoredSurface }: LiveSessionPlace,
    identity: PtyControllerTerminalIdentity | undefined
  ): void {
    const { orchestration } = this.deps
    const pty = this.deps.registry().recordPtyWorktree(session.id, worktreeId, {
      connected: true,
      ...(session.incarnationId ? { incarnationId: session.incarnationId } : {}),
      agentSessionOwners: session.incarnationId ? (session.agentSessionOwners ?? []) : [],
      spawnPaneKey: session.paneKey ?? null,
      ...(worktreeInferredFromCwd ? { worktreeInferredFromCwd: true } : {}),
      ...(session.wslDistro !== undefined
        ? { isWsl: Boolean(session.wslDistro), wslDistro: session.wslDistro }
        : {}),
      ...(restoredSurface ? { tabId: restoredSurface.tabId, paneKey: restoredSurface.paneKey } : {})
    })
    if (restoredSurface && identity) {
      orchestration.orchestrationCallerVerifier.rememberRestored(
        pty,
        identity.handle,
        identity.incarnationId
      )
    } else {
      orchestration.forgetRestoredAuthority(session.id)
    }
    if (pty.lastOutputAt === null) {
      // Why at discovery: a wait can start before a surviving session's attach runs.
      awaitReattachedTerminalPaint(pty, Date.now(), false)
    }
    // Why even after output: attach can arm the fence and see output before this inventory lands.
    pty.adoptedRootProcess = session.rootProcessId
      ? { incarnationId: pty.incarnationId, pid: session.rootProcessId }
      : null
    pty.controllerTitle = session.title?.trim() || null
    this.ptyHost.mainDaemonAttachments.reconcile(session.id)
  }
}
