import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  physicalWorkspaceOf,
  type PersonWorkspaceRef
} from '#shared/workspace/identity/person-workspace-key'
import { matchesProcessIncarnation } from '../../orchestration/terminal-authority/release/worker-terminal-process-liveness'
import { resolveStructuredWorkerAuthority } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { orchestrationHostScopeOf } from '../../orchestration/terminal-authority/verify-orchestration-compatibility-caller'
import type { TerminalHandleLeaves } from '../identity/terminal-handle-leaves'
import type { TerminalHandles } from '../identity/terminal-handles'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import type { NamedTerminals } from './named-terminals'
import type { PaneTerminals } from './pane-terminals'
import { teammateOfPtyId } from './pty-audience'
import type { TerminalRecordsDeps } from './terminal-records-contract'

/** Where orchestration finds the agent behind a handle: its pane, workspace and process. Chats and SSH guests have these too. */
export class TerminalAddresses {
  constructor(
    private readonly deps: Pick<TerminalRecordsDeps, 'host' | 'orchestration' | 'resume'>,
    private readonly identity: TerminalIdentitySource,
    private readonly terminalHandles: TerminalHandles,
    private readonly handleLeaves: TerminalHandleLeaves,
    private readonly named: NamedTerminals,
    private readonly panes: PaneTerminals
  ) {}

  // Dispatch uses remint-stable pane keys; unresolved handles return null so best-effort dispatch can proceed.
  paneKeyOf(handle: string, context?: TerminalIdentityReadContext): string | null {
    return (
      this.structuredWorker(handle, context)?.paneKey ??
      this.terminalPaneKeyOf(handle, context) ??
      this.sshGuest(handle, context)?.paneKey ??
      null
    )
  }

  livePaneKeyOf(handle: string, context?: TerminalIdentityReadContext): string | null {
    const structured = this.structuredWorker(handle)
    if (structured) {
      // Runtime-owned structured workers accept direct mail even at rest; sending starts their agent.
      return structured.paneKey
    }
    // An Agent-slept terminal keeps its pane mailbox: delivery wakes it in place.
    const slept = this.deps.resume().sleptAgents.paneForHandle(handle)
    if (slept) {
      return slept.paneKey
    }
    const named = this.named.livePty(handle, context)
    if (named) {
      return named.pty.connected ? this.panes.keyOf(named.pty, context) : null
    }
    try {
      const leaf = this.handleLeaves.resolveLive(handle, context)
      if (!leaf?.ptyId) {
        return this.sshGuest(handle, context)?.paneKey ?? null
      }
      const pty = this.identity.ptys.get(leaf.ptyId)
      return pty?.connected === false ? null : this.terminalPaneKeyOf(handle, context)
    } catch {
      return null
    }
  }

  /** The pane of a handle's terminal, or the pane its record names once that terminal is gone. */
  terminalPaneKeyOf(handle: string, context?: TerminalIdentityReadContext): string | null {
    const livePaneKey = this.panes.keyOf(this.named.livePty(handle, context)?.pty, context)
    if (livePaneKey) {
      return livePaneKey
    }
    const record = this.identity.handles.get(handle)
    if (
      !record ||
      record.runtimeId !== this.deps.host.runtimeId ||
      !isTerminalLeafId(record.leafId)
    ) {
      return null
    }
    return makePaneKey(record.tabId, record.leafId)
  }

  /** The workspace a terminal runs in (a teammate's own runs in its Home), as orchestration and
   *  automations address it. */
  worktreeIdOf(handle: string, context?: TerminalIdentityReadContext): string | null {
    const record = this.identity.handles.get(handle)
    const filed =
      this.named.livePty(handle, context)?.pty.worktreeId ||
      (record?.runtimeId === this.deps.host.runtimeId ? record.worktreeId : null)
    return filed ? physicalWorkspaceOf(filed) : null
  }

  /** The teammate whose own terminal a handle names. Its PTY binding outlives a window graph reload,
   *  so no reload hides it. */
  teammateOf(handle: string): PersonWorkspaceRef | null {
    const ptyId =
      this.identity.handles.get(handle)?.ptyId ?? this.identity.firstReversePtyId(handle)
    return ptyId ? teammateOfPtyId(ptyId, this.identity.ptys.get(ptyId)) : null
  }

  processIncarnationOf(handle: string, context?: TerminalIdentityReadContext): string | null {
    const structured = this.structuredWorker(handle, context)
    if (structured) {
      return structured.processIncarnation
    }
    const live = this.named.livePty(handle, context)
    const record = live?.record ?? this.identity.handles.get(handle)
    const ptyId = record?.ptyId
    const pty =
      live?.pty ?? (ptyId ? this.identity.ptys.get(ptyId) : this.named.retainedPty(handle))
    if (pty?.incarnationId) {
      return `${pty.ptyId}:${pty.incarnationId}`
    }
    if (!record?.ptyId) {
      return this.sshGuest(handle, context)?.processIncarnation ?? null
    }
    // Legacy providers retain the runtime/PTY/generation fence.
    return `${this.deps.host.runtimeId}:${record.ptyId}:${record.ptyGeneration}`
  }

  /** Recover a handle only for an exact live process incarnation and known host scope; never close a
   *  replacement under a reused PTY id. workerShow also uses this without lease rechecks. */
  handleOfProcess(processIncarnation: string, serializedHostScope: string | null): string | null {
    if (!processIncarnation || !serializedHostScope) {
      return null
    }
    for (const [ptyId, pty] of this.identity.ptys) {
      // Match the complete incarnation rather than splitting colons: PTY/incarnation ids may contain them, and missing-incarnation legacy ids stay fail-closed.
      if (!matchesProcessIncarnation(ptyId, pty.incarnationId, processIncarnation)) {
        continue
      }
      const hostScope = orchestrationHostScopeOf(pty)
      // A colon-ambiguous foreign-host decoy must not hide a later genuine same-scope match.
      if (hostScope && JSON.stringify(hostScope) === serializedHostScope) {
        return this.terminalHandles.issuePty(pty)
      }
    }
    return null
  }

  private structuredWorker(handle: string, context?: TerminalIdentityReadContext) {
    const { openedDb } = this.deps.orchestration
    return resolveStructuredWorkerAuthority(handle, openedDb, context?.structured)?.identity
  }

  private sshGuest(handle: string, context?: TerminalIdentityReadContext) {
    return this.deps.orchestration.orchestrationSshAttachments.terminalOf(handle, context)
  }
}
