import type {
  OrchestrationCompatibilityEvidence,
  OrchestrationCompatibilityHostStamp
} from '#shared/orchestration/orchestration-compatibility-evidence'
import type {
  OrchestrationCompatibilityCallerAuthority,
  OrchestrationCompatibilitySshAttachmentAuthority,
  OrchestrationCompatibilitySshTerminal,
  OrchestrationCompatibilityTerminalAuthority,
  RestoredOrchestrationAuthorityReceipt
} from './orchestration-compatibility-authority'
import { createHash } from 'node:crypto'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeConstructionBindings as HostBindings } from '../../construction/runtime-construction-dependencies'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { confirmAskingAgent, type AskingAgentIdentity } from './asking-agent-confirmation'
import { proveTerminalLaunch, type TerminalLaunchProofReaders } from './terminal-launch-proof'

type HostScope = OrchestrationCompatibilityTerminalAuthority['hostScope']

export type OrchestrationCallerVerifierHost = {
  getDispatchAuthority(handle: string): OrchestrationCompatibilityTerminalAuthority | null
  attestHookAuthority: NonNullable<HostBindings['attestAgentHookCompatibilityAuthority']>
  paneOf: PtyPaneOf
  heldLaunchTokenHash: (ptyId: string) => string | null
  restoredAuthorityByPtyId: Map<string, RestoredOrchestrationAuthorityReceipt>
  sshTerminals: ReadonlyMap<string, OrchestrationCompatibilitySshTerminal>
  sshAttachments: ReadonlyMap<string, OrchestrationCompatibilitySshAttachmentAuthority>
}

/** The host a terminal's agent runs on; null for a WSL terminal of unknown distro. */
export function orchestrationHostScopeOf(
  pty: Pick<RuntimePtyWorktreeRecord, 'connectionId' | 'isWsl' | 'wslDistro'>
): HostScope | null {
  if (pty.connectionId) {
    return { kind: 'ssh', targetId: pty.connectionId }
  }
  if (pty.isWsl || pty.wslDistro) {
    return pty.wslDistro ? { kind: 'wsl', hostId: 'local', distro: pty.wslDistro } : null
  }
  return { kind: 'local', hostId: 'local' }
}

/** Proves which live terminal an orchestration caller is. */
export class OrchestrationCallerVerifier {
  private readonly launchProofReaders: TerminalLaunchProofReaders

  constructor(private readonly host: OrchestrationCallerVerifierHost) {
    this.launchProofReaders = {
      restoredReceipt: (ptyId) => host.restoredAuthorityByPtyId.get(ptyId),
      hostScopesEqual: (left, right) => this.hostScopesEqual(left, right),
      attest: (claim) => host.attestHookAuthority(claim)
    }
  }

  verify(
    evidence: OrchestrationCompatibilityEvidence | null | undefined,
    options?: { currentRuntimeLaunchSufficient?: boolean }
  ): OrchestrationCompatibilityCallerAuthority | null {
    const terminalHandle =
      typeof evidence?.terminalHandle === 'string' ? evidence.terminalHandle.trim() : ''
    const claimedPaneKey = typeof evidence?.paneKey === 'string' ? evidence.paneKey.trim() : ''
    const launchToken = typeof evidence?.launchToken === 'string' ? evidence.launchToken.trim() : ''
    const host = evidence?.host
    if (!terminalHandle || !claimedPaneKey || !launchToken) {
      return null
    }
    const sshHost = host?.kind === 'ssh' ? host : undefined
    const bridged = sshHost ? this.verifyBridgedSshTerminal(sshHost) : undefined
    if (sshHost && bridged) {
      // COMPAT(legacy-relay-bridge): no hook can attest a terminal this runtime does not host; the
      // bridge bound this one to its lease and Dispatch records for the attachment's one call.
      return bridged.handle === terminalHandle &&
        bridged.paneKey === claimedPaneKey &&
        bridged.processIncarnation
        ? this.freezeAuthority(
            { hostScope: { kind: 'ssh', targetId: sshHost.targetId } },
            bridged.processIncarnation,
            claimedPaneKey,
            terminalHandle,
            createHash('sha256').update(launchToken).digest('hex')
          )
        : null
    }
    const terminal = this.host.getDispatchAuthority(terminalHandle)
    if (
      !terminal?.processIncarnation ||
      !terminal.paneKey ||
      !this.hostMatches(terminal.hostScope, host)
    ) {
      return null
    }
    const launchTokenHash = createHash('sha256').update(launchToken).digest('hex')
    const provedPaneKey = proveTerminalLaunch(
      this.launchProofReaders,
      terminal,
      launchTokenHash,
      claimedPaneKey,
      options
    )
    return provedPaneKey
      ? this.freezeAuthority(
          terminal,
          terminal.processIncarnation,
          provedPaneKey,
          terminalHandle,
          launchTokenHash
        )
      : null
  }

  /** The terminal of the agent `identity` proved, if it still runs in `paneKey`; see `confirmAskingAgent`. */
  confirmAgent(
    paneKey: string,
    identity: AskingAgentIdentity,
    handleForPane: (paneKey: string) => string | null
  ): string | null {
    return confirmAskingAgent(
      {
        ...this.launchProofReaders,
        handleForPane,
        terminalOf: (handle) => this.host.getDispatchAuthority(handle),
        heldLaunchTokenHash: this.host.heldLaunchTokenHash
      },
      paneKey,
      identity
    )
  }

  private verifyBridgedSshTerminal(
    host: Extract<OrchestrationCompatibilityHostStamp, { kind: 'ssh' }>
  ): OrchestrationCompatibilitySshTerminal | undefined {
    const terminal = this.host.sshTerminals.get(host.attachmentId)
    return terminal && this.hostMatches({ kind: 'ssh', targetId: host.targetId }, host)
      ? terminal
      : undefined
  }

  private freezeAuthority(
    terminal: Pick<OrchestrationCompatibilityTerminalAuthority, 'hostScope'>,
    processIncarnation: string,
    paneKey: string,
    terminalHandle: string,
    launchTokenHash: string
  ): OrchestrationCompatibilityCallerAuthority {
    return Object.freeze({
      hostScope: Object.freeze({ ...terminal.hostScope }),
      paneKey,
      terminalHandle,
      processIncarnation,
      launchTokenHash
    })
  }

  private hostMatches(
    hostScope: HostScope,
    host: OrchestrationCompatibilityHostStamp | undefined
  ): boolean {
    if (hostScope.kind === 'local') {
      return host === undefined
    }
    if (hostScope.kind === 'wsl') {
      return (
        host?.kind === 'wsl' && host.hostId === hostScope.hostId && host.distro === hostScope.distro
      )
    }
    if (host?.kind !== 'ssh' || host.targetId !== hostScope.targetId) {
      return false
    }
    const authority = this.host.sshAttachments.get(host.attachmentId)
    return (
      authority?.targetId === host.targetId &&
      authority.connectionIncarnation === host.connectionIncarnation
    )
  }

  private hostScopesEqual(left: HostScope, right: HostScope): boolean {
    if (left.kind !== right.kind) {
      return false
    }
    if (left.kind === 'local' && right.kind === 'local') {
      return left.hostId === right.hostId
    }
    if (left.kind === 'wsl' && right.kind === 'wsl') {
      return left.hostId === right.hostId && left.distro === right.distro
    }
    return left.kind === 'ssh' && right.kind === 'ssh' && left.targetId === right.targetId
  }

  rememberRestored(
    pty: RuntimePtyWorktreeRecord,
    terminalHandle: string,
    incarnationId: string
  ): void {
    const { paneKey } = this.host.paneOf(pty)
    const hostScope = orchestrationHostScopeOf(pty)
    if (!paneKey || !parsePaneKey(paneKey) || !hostScope) {
      this.host.restoredAuthorityByPtyId.delete(pty.ptyId)
      return
    }
    this.host.restoredAuthorityByPtyId.set(
      pty.ptyId,
      Object.freeze({
        ptyId: pty.ptyId,
        worktreeId: pty.worktreeId,
        terminalHandle,
        paneKey,
        processIncarnation: `${pty.ptyId}:${incarnationId}`,
        hostScope: Object.freeze({ ...hostScope })
      })
    )
  }
}
