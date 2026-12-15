import { OrcaRuntimeWithSerializeHeadlessTerminalBuffer } from '../../terminal/output/headless-buffer-snapshot'
import type {
  OrchestrationCompatibilityEvidence,
  OrchestrationCompatibilityHostStamp
} from '../../../../shared/orchestration/orchestration-compatibility-evidence'
import type {
  OrchestrationCompatibilityCallerAuthority,
  OrchestrationCompatibilitySshTerminal,
  OrchestrationCompatibilityTerminalAuthority
} from './orchestration-compatibility-authority'
import { createHash } from 'node:crypto'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { confirmAskingAgent, type AskingAgentIdentity } from './asking-agent-confirmation'
import { proveTerminalLaunch, type TerminalLaunchProofReaders } from './terminal-launch-proof'

export abstract class OrcaRuntimeWithVerifyOrchestrationCompatibilityCaller extends OrcaRuntimeWithSerializeHeadlessTerminalBuffer {
  abstract getOrchestrationDispatchAuthority(
    handle: string
  ): OrchestrationCompatibilityTerminalAuthority | null
  abstract getTerminalHandleForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): string | null

  verifyOrchestrationCompatibilityCaller(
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
        ? this.freezeOrchestrationCompatibilityCallerAuthority(
            { hostScope: { kind: 'ssh', targetId: sshHost.targetId } },
            bridged.processIncarnation,
            claimedPaneKey,
            terminalHandle,
            createHash('sha256').update(launchToken).digest('hex')
          )
        : null
    }
    const terminal = this.getOrchestrationDispatchAuthority(terminalHandle)
    if (
      !terminal?.processIncarnation ||
      !terminal.paneKey ||
      !this.orchestrationCompatibilityHostMatches(terminal.hostScope, host)
    ) {
      return null
    }
    const launchTokenHash = createHash('sha256').update(launchToken).digest('hex')
    const provedPaneKey = proveTerminalLaunch(
      this.terminalLaunchProofReaders(),
      terminal,
      launchTokenHash,
      claimedPaneKey,
      options
    )
    return provedPaneKey
      ? this.freezeOrchestrationCompatibilityCallerAuthority(
          terminal,
          terminal.processIncarnation,
          provedPaneKey,
          terminalHandle,
          launchTokenHash
        )
      : null
  }

  private terminalLaunchProofReaders(): TerminalLaunchProofReaders {
    return {
      restoredReceipt: (ptyId) => this.restoredOrchestrationAuthorityByPtyId.get(ptyId),
      hostScopesEqual: (left, right) => this.orchestrationCompatibilityHostScopesEqual(left, right),
      attest: (candidate) => this.attestAgentHookCompatibilityAuthorityFn?.(candidate) ?? null
    }
  }

  /** The terminal of the agent that `identity` proved, if that agent still runs in `paneKey`; see
   *  `confirmAskingAgent`. */
  confirmOrchestrationCompatibilityAgent(
    paneKey: string,
    identity: AskingAgentIdentity
  ): string | null {
    return confirmAskingAgent(
      {
        ...this.terminalLaunchProofReaders(),
        handleForPane: (pane) => this.getTerminalHandleForPaneKey(pane),
        terminalOf: (handle) => this.getOrchestrationDispatchAuthority(handle)
      },
      paneKey,
      identity
    )
  }

  private verifyBridgedSshTerminal(
    host: Extract<OrchestrationCompatibilityHostStamp, { kind: 'ssh' }>
  ): OrchestrationCompatibilitySshTerminal | undefined {
    const terminal = this.orchestrationCompatibilitySshTerminals.get(host.attachmentId)
    return terminal &&
      this.orchestrationCompatibilityHostMatches({ kind: 'ssh', targetId: host.targetId }, host)
      ? terminal
      : undefined
  }

  protected freezeOrchestrationCompatibilityCallerAuthority(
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

  protected orchestrationCompatibilityHostMatches(
    hostScope: OrchestrationCompatibilityTerminalAuthority['hostScope'],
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
    const authority = this.orchestrationCompatibilitySshAttachments.get(host.attachmentId)
    return (
      authority?.targetId === host.targetId &&
      authority.connectionIncarnation === host.connectionIncarnation
    )
  }

  protected orchestrationCompatibilityHostScopesEqual(
    left: OrchestrationCompatibilityTerminalAuthority['hostScope'],
    right: OrchestrationCompatibilityTerminalAuthority['hostScope']
  ): boolean {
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

  protected getOrchestrationCompatibilityHostScope(
    pty: RuntimePtyWorktreeRecord
  ): OrchestrationCompatibilityTerminalAuthority['hostScope'] | null {
    if (pty.connectionId) {
      return { kind: 'ssh', targetId: pty.connectionId }
    }
    if (pty.isWsl || pty.wslDistro) {
      return pty.wslDistro ? { kind: 'wsl', hostId: 'local', distro: pty.wslDistro } : null
    }
    return { kind: 'local', hostId: 'local' }
  }

  protected rememberRestoredOrchestrationAuthority(
    pty: RuntimePtyWorktreeRecord,
    terminalHandle: string,
    incarnationId: string
  ): void {
    const { paneKey } = this.paneOfPty(pty)
    const hostScope = this.getOrchestrationCompatibilityHostScope(pty)
    if (!paneKey || !parsePaneKey(paneKey) || !hostScope) {
      this.restoredOrchestrationAuthorityByPtyId.delete(pty.ptyId)
      return
    }
    this.restoredOrchestrationAuthorityByPtyId.set(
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
