import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import { OrcaRuntimeWithTerminalScreenGuards } from './terminal-screen-guards'
import {
  orchestrationHostScopeOf,
  OrchestrationCallerVerifier
} from '../../orchestration/terminal-authority/verify-orchestration-compatibility-caller'
import type {
  OrchestrationCompatibilityTerminalAuthority,
  OrchestrationCompatibilityCallerAuthority
} from '../../orchestration/terminal-authority/orchestration-compatibility-authority'
import { createHash } from 'node:crypto'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import { resolveLocalProjectRuntimeForWorktreeId } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type { AgentDetectionHost } from '../../../preflight/workspace-agent-detection'
import { resolveRuntimeAgentDetectionHost } from '../../workspaces/catalog/runtime-agent-detection-host'
import { resolveRuntimeTerminalOrchestrationCliTarget } from '../../orchestration/workers/launch/orchestration-cli-command'
import {
  readAgentOrchestrationProjectionRecords,
  readCapturedOrchestrationFleetAgentStatusSnapshot
} from '../../orchestration/addressing/orchestration-fleet-agent-status-snapshot'
import { resolveStructuredWorkerAuthority } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { matchesProcessIncarnation } from '../../orchestration/terminal-authority/release/worker-terminal-process-liveness'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { claimIdleShellPrompt } from '../input/idle-shell-prompt-claim'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'

/** The folder a terminal in this workspace starts in: a Task Folder's root, not the checkout its id spells. */
function workspaceStartPath(
  store: RuntimeStore | null,
  workspaceId: string,
  hostId: ExecutionHostId
): string | undefined {
  const scope = parseWorkspaceKey(physicalWorkspaceOf(workspaceId))
  if (scope?.type === 'folder') {
    return store?.getFolderWorkspace?.(scope.folderWorkspaceId)?.folderPath
  }
  const worktreeId = scope?.worktreeId ?? workspaceId
  const meta = store?.peekWorktreeMetaForHost
    ? store.peekWorktreeMetaForHost(worktreeId, hostId)
    : store?.getWorktreeMeta(worktreeId)
  return meta?.taskFolderRoot ?? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
}

export abstract class OrcaRuntimeWithGetOrchestrationDispatchAuthority extends OrcaRuntimeWithTerminalScreenGuards {
  protected readonly orchestrationCallerVerifier = new OrchestrationCallerVerifier({
    getDispatchAuthority: (handle) => this.getOrchestrationDispatchAuthority(handle),
    attestHookAuthority: (claim) => this.attestAgentHookCompatibilityAuthorityFn?.(claim) ?? null,
    paneOf: (pty) => this.paneOfPty(pty),
    restoredAuthorityByPtyId: this.restoredOrchestrationAuthorityByPtyId,
    sshTerminals: this.orchestrationSshAttachments.terminals,
    sshAttachments: this.orchestrationSshAttachments.attachments
  })

  verifyOrchestrationCompatibilityCaller(
    evidence: OrchestrationCompatibilityEvidence | null | undefined,
    options?: { currentRuntimeLaunchSufficient?: boolean }
  ): OrchestrationCompatibilityCallerAuthority | null {
    return this.orchestrationCallerVerifier.verify(evidence, options)
  }

  getOrchestrationCompatibilityHostId(): 'local' {
    return 'local'
  }

  getTerminalProcessIncarnation(
    handle: string,
    context?: TerminalIdentityReadContext
  ): string | null {
    const structured = resolveStructuredWorkerAuthority(
      handle,
      this.getOrchestrationDbIfAvailable?.() ?? null,
      context?.structured
    )
    if (structured) {
      return structured.identity.processIncarnation
    }
    const live = this.getLivePtyForHandle(handle, context)
    const record = live?.record ?? this.handles.get(handle)
    const ptyId = record?.ptyId
    const pty = live?.pty ?? (ptyId ? this.ptysById.get(ptyId) : this.getRetainedHandlePty(handle))
    if (pty?.incarnationId) {
      return `${pty.ptyId}:${pty.incarnationId}`
    }
    if (!record?.ptyId) {
      return (
        this.orchestrationSshAttachments.terminalOf(handle, context)?.processIncarnation ?? null
      )
    }
    // Legacy providers retain the runtime/PTY/generation fence.
    return `${this.runtimeId}:${record.ptyId}:${record.ptyGeneration}`
  }
  abstract getAgentStatusOrchestrationContextForPaneKey(
    paneKey: string
  ): AgentStatusOrchestrationContext | undefined

  protected claimIdleShellPromptForPty(ptyId: string): Promise<boolean> {
    const readPane = this.getAgentStatusSnapshotForPaneFn
    return claimIdleShellPrompt({
      hasPaneAgent: () => {
        const paneKeys = [...this.ptyPaneKeys.collect(ptyId)]
        // No store, no pane identity, or any row at all keeps the settle; a stale row costs only the wait.
        return (
          this.getPaneTerminalAgent(ptyId) !== null ||
          !readPane ||
          paneKeys.length === 0 ||
          paneKeys.some((paneKey) => readPane(paneKey).length > 0)
        )
      },
      claimPromptMarker: () =>
        this.headlessTerminals.get(ptyId)?.ownership.claimIdlePrompt() === true,
      confirmShellForeground: async () =>
        (await this.ptyController?.confirmShellForeground?.(ptyId)) === true
    })
  }

  /** Status cleanup also owns runtime-admitted legacy OSC rows; orchestration authority does not. */
  protected collectAgentStatusPaneKeysForPty(ptyId: string): Set<string> {
    return this.ptyPaneKeys.collectForAgentStatus(ptyId)
  }

  getOrchestrationDispatchAuthority(
    terminalHandle: string,
    context?: TerminalIdentityReadContext
  ): OrchestrationCompatibilityTerminalAuthority | null {
    const structured = resolveStructuredWorkerAuthority(
      terminalHandle,
      this.getOrchestrationDbIfAvailable?.() ?? null,
      context?.structured
    )
    if (structured) {
      return {
        runtimeId: this.runtimeId,
        terminalHandle,
        // Empty PTY/token prevent restored-receipt fallback from granting hook attestation to a structured session with no PTY or launch secret.
        ptyId: '',
        worktreeId: structured.identity.worktreeId,
        processIncarnation: structured.identity.processIncarnation,
        paneKey: structured.identity.paneKey,
        launchTokenHash: null,
        hostScope: structured.identity.hostScope
      }
    }
    let ptyId: string | null
    try {
      ptyId =
        this.getLivePtyForHandle(terminalHandle, context)?.pty.ptyId ??
        this.resolveLiveLeafForHandle(terminalHandle)?.ptyId ??
        null
    } catch {
      return null
    }
    if (!ptyId) {
      return null
    }
    const pty = this.ptysById.get(ptyId)
    if (!pty?.connected) {
      return null
    }
    const hostScope = orchestrationHostScopeOf(pty)
    if (!hostScope) {
      return null
    }
    return {
      runtimeId: this.runtimeId,
      terminalHandle,
      ptyId,
      worktreeId: pty.worktreeId,
      processIncarnation: this.getTerminalProcessIncarnation(terminalHandle, context),
      paneKey: (context ? context.paneOf(pty) : this.paneOfPty(pty)).paneKey,
      launchTokenHash: pty.launchToken
        ? createHash('sha256').update(pty.launchToken).digest('hex')
        : null,
      hostScope
    }
  }

  protected abstract noteAutomaticSwitchPtyExited(ptyId: string): void

  /** `confirmedExit`: a command mark finished the launched command (whether its agent quit or
   *  stopped is the host's proof to tell); undefined when the PTY exited. */
  protected retirePtyAgentLaunchAuthority(ptyId: string, confirmedExit?: boolean): void {
    this.noteAutomaticSwitchPtyExited(ptyId)
    this.antigravityPaneMoves.forget(ptyId)
    const finishedBefore = this.ptysById.get(ptyId)?.launchEvidence?.kind === 'gone'
    const pty = this.daemonLaunchNotes.retireHeld(ptyId)
    const receipt = this.restoredOrchestrationAuthorityByPtyId.get(ptyId)
    const launch = pty && (pty.launchToken || pty.launchAgent || pty.launchCommandAgent)
    // A restored receipt whose launch already finished retires nothing; an agent typed since is
    // the launchless mark's to prove.
    if (!pty || (!launch && (!receipt || finishedBefore))) {
      this.restoredOrchestrationAuthorityByPtyId.delete(ptyId)
      this.daemonLaunchNotes.noticeLaunchlessMark(ptyId, confirmedExit)
      return
    }
    const exited = confirmedExit === true && Boolean(launch || receipt)
    // Why: collect before the delete below, which drops the restored-authority receipt a
    // receipt-only pane's key comes from.
    const paneKeys = this.ptyPaneKeys.collect(ptyId)
    const changed = Boolean(pty.launchToken || pty.launchIncarnationId)
    this.restoredOrchestrationAuthorityByPtyId.delete(ptyId)
    this.terminalIdentity.setPtyLaunchIdentity(pty, null, null)
    pty.launchAgent = null
    pty.launchCommandAgent = null
    for (const paneKey of paneKeys) {
      this.retireAgentHookCompatibilityAuthorityFn?.(paneKey, { confirmedExit: exited })
    }
    if (changed) {
      void this.refreshAgentSenderAssociations().catch(console.warn)
    }
  }

  async resolveTerminalCwd(handle: string): Promise<string | null> {
    const ptyId = this.resolveLeafForHandle(handle)?.ptyId
    if (!ptyId) {
      return null
    }
    const tracked = this.terminalCwds.cwdOf(ptyId)
    if (tracked) {
      return tracked
    }
    try {
      const cwd = await this.ptyController?.getCwd?.(ptyId)
      return cwd && cwd.trim().length > 0 ? cwd : null
    } catch {
      return null
    }
  }

  resolveTerminalFileUriHostname(handle: string): string | null {
    const ptyId = this.resolveLeafForHandle(handle)?.ptyId
    return ptyId ? (this.terminalCwds.fileUriHostnameOf(ptyId) ?? null) : null
  }

  // Why: remote clients cannot resolve this runtime's WSL project preference,
  // so host-affecting RPCs (skill discovery) resolve it from the owning store.
  resolveProjectRuntimeForWorktree(
    worktreeId: string | null | undefined
  ): ProjectExecutionRuntimeResolution | undefined {
    return this.store && worktreeId
      ? resolveLocalProjectRuntimeForWorktreeId(this.requireStore(), worktreeId)
      : undefined
  }

  async resolveAgentDetectionHost(
    worktreeId: string | null | undefined,
    repoId?: string
  ): Promise<AgentDetectionHost> {
    return resolveRuntimeAgentDetectionHost(
      {
        store: this.store,
        resolveRepo: (selector) => this.resolveRepoSelector(selector),
        resolveWorktree: (selector) => this.resolveGitWorktreeSelector(selector)
      },
      worktreeId,
      repoId
    )
  }

  getOrchestrationFleetAgentStatusSnapshot(
    context?: TerminalIdentityReadContext,
    rows = this.getAgentStatusSnapshotFn?.() ?? []
  ) {
    // Share one identity read context across all rows so callers without one never fall back to O(rows * ptys) scans.
    const readContext = context ?? this.createTerminalIdentityReadContext()
    // One facts view per fleet read; per-pane raw lookups refreshed surfaces/facts on every row.
    const dependencies = this.agentOrchestrationDependencies({
      paneOf: (pty) => readContext.paneOf(pty),
      issueLeafHandle: (leaf) => this.issueHandle(leaf, readContext),
      issuePtyHandle: (pty) => this.issuePtyHandle(pty, readContext),
      getWorktreeId: (handle) => this.getTerminalWorktreeIdForHandle(handle, readContext),
      getHandleForPaneKey: (pane) => this.getTerminalHandleForPaneKey(pane, readContext),
      getPaneKey: (handle) => this.getPaneKeyForTerminalHandle(handle, readContext),
      getDispatchAuthority: (handle) => this.getOrchestrationDispatchAuthority(handle, readContext),
      getSessionRecords: () => readAgentOrchestrationProjectionRecords(readContext)
    })
    return readCapturedOrchestrationFleetAgentStatusSnapshot(
      {
        getAgentStatusSnapshotFn: () => rows,
        readObservedAgentStatusPaneIdentityFn: (pane) =>
          this.readObservedAgentStatusPaneIdentityFn(pane),
        getAgentStatusTerminalHandleForPaneKey: (pane) =>
          this.getTerminalHandleForPaneKey(pane, readContext) ?? undefined,
        getTerminalProcessIncarnation: (handle) =>
          this.getTerminalProcessIncarnation(handle, readContext)
      },
      dependencies
    )
  }

  getTerminalOrchestrationCliTarget(handle: string) {
    return resolveRuntimeTerminalOrchestrationCliTarget(handle, {
      resolvePtyId: (h) => this.getTerminalPtyIdForHandle(h) ?? this.resolveLeafForHandle(h)?.ptyId,
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getProjectRuntime: (pty) =>
        this.store
          ? resolveLocalProjectRuntimeForWorktreeId(this.requireStore(), pty.worktreeId)
          : undefined,
      getWorkspacePath: (workspaceId, hostId) =>
        workspaceStartPath(this.store, workspaceId, hostId),
      orchestrationDb: this.getOrchestrationDbIfAvailable?.() ?? null
    })
  }
  /** Recover a handle only for an exact live process incarnation and known host scope; never close a replacement under a reused PTY id. workerShow also uses this without lease rechecks. */
  resolveTerminalHandleByProcessIncarnation(
    processIncarnation: string,
    serializedHostScope: string | null
  ): string | null {
    if (!processIncarnation || !serializedHostScope) {
      return null
    }
    // Match the complete incarnation rather than splitting colons: PTY/incarnation ids may contain them, and missing-incarnation legacy ids stay fail-closed.
    for (const [ptyId, pty] of this.ptysById) {
      if (!matchesProcessIncarnation(ptyId, pty.incarnationId, processIncarnation)) {
        continue
      }
      const hostScope = orchestrationHostScopeOf(pty)
      if (!hostScope || JSON.stringify(hostScope) !== serializedHostScope) {
        // A colon-ambiguous foreign-host decoy must not hide a later genuine same-scope match.
        continue
      }
      return this.issuePtyHandle(pty)
    }
    return null
  }
}
