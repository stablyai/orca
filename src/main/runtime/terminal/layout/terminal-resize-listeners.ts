import { sessionIdFromStructuredWorkerIncarnation } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import '../../rpc/methods/orchestration/structured-workers/orchestration-structured-worker-lifecycle'
import { observeStructuredWorker } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { OrcaRuntimeWithApplyMobileDisplayMode } from './terminal-display-mode'
import { addListenerToMap } from './terminal-listener-map'
import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'

import { DEFAULT_TERMINAL_LIST_LIMIT } from '../query/terminal-list-limit'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../lifecycle/pty-controller-inventory-budget'
import type {
  RuntimeTerminalClose,
  RuntimeTerminalListResult,
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { PtySurfaceTopology } from '../surface/pty-recorded-surface-topology'
import {
  classifyIndexedWorkerTerminalProcessIncarnation,
  indexWorkerTerminalProcesses,
  type WorkerTerminalHostInventory
} from '../../orchestration/terminal-authority/release/worker-terminal-process-liveness'
import { localWorkerTerminalStartedInEarlierBoot } from '../../orchestration/terminal-authority/release/worker-terminal-boot-exit-proof'
import { readSystemBootId } from '../../../system/system-boot'
import { InProcessWorkerExitEvidence } from '../../orchestration/terminal-authority/release/in-process-worker-exit-evidence'
import { parseWorkerTerminalHostScope } from '../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  collectParentSessionBoundCleanupTargets,
  executeParentSessionBoundClose,
  type ParentSessionBoundCleanupTarget,
  type ParentSessionBoundCloseResult
} from '../ownership/terminal-parent-session-cleanup'
import { applyParentSessionToPtyRecord } from '../ownership/terminal-parent-session'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { HOST_STATE_PERSON } from '../../../bots/team-share/teammate-rules'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { ExplicitCloseStop } from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'

export abstract class OrcaRuntimeWithSubscribeToTerminalResize extends OrcaRuntimeWithApplyMobileDisplayMode {
  private readonly inProcessWorkerExits = new InProcessWorkerExitEvidence()
  protected abstract ptySurfaceTopology(): PtySurfaceTopology
  protected abstract stopExplicitlyClosedTabPtys(
    ptyIds: readonly string[],
    addressedPtyId: string
  ): Promise<ExplicitCloseStop>
  abstract closeTerminalTab(handle: string): Promise<RuntimeTerminalClose>
  subscribeToTerminalResize(
    ptyId: string,
    listener: (event: {
      cols: number
      rows: number
      displayMode: string
      reason: string
      seq?: number
    }) => void
  ): () => void {
    return addListenerToMap(this.resizeListeners, ptyId, listener)
  }

  protected notifyTerminalResize(
    ptyId: string,
    event: { cols: number; rows: number; displayMode: string; reason: string; seq?: number }
  ): void {
    const listeners = this.resizeListeners.get(ptyId)
    if (!listeners) {
      return
    }
    notifyRuntimeListeners(listeners, (listener) => listener(event), 'pty-resize')
  }

  async listTerminals(
    worktreeSelector?: string,
    limit = DEFAULT_TERMINAL_LIST_LIMIT,
    opts: {
      handles?: readonly string[]
      parentSessionId?: string
      parentSessionIds?: ReadonlySet<string>
      requireFreshPtyLiveness?: boolean
      includeVisualLayouts?: boolean
      takes?: (filedIn: string) => boolean
      alternateScreenGridPreviews?: boolean
    } = {}
  ): Promise<RuntimeTerminalListResult> {
    return this.terminalList.list(worktreeSelector, limit, opts)
  }

  applyParentSessionToTabPtys(
    tabId: string,
    ptyId: string | null | undefined,
    opts: { parentSessionId?: string; parentSessionTitle?: string; parentSessionKeepOpen?: true }
  ): void {
    if (!opts.parentSessionId) {
      return
    }
    const direct = ptyId ? this.ptysById.get(ptyId) : undefined
    if (direct) {
      applyParentSessionToPtyRecord(direct, opts)
    }
    for (const leaf of this.leaves.values()) {
      if (leaf.tabId === tabId && leaf.ptyId) {
        const pty = this.ptysById.get(leaf.ptyId)
        if (pty) {
          applyParentSessionToPtyRecord(pty, opts)
        }
      }
    }
  }

  listParentSessionBoundCleanupTargets(
    parentSessionIds: ReadonlySet<string>
  ): ParentSessionBoundCleanupTarget[] {
    const workspaceSessions = (this.store?.getWorkspaceSessionHostIds?.() ?? ['local']).flatMap(
      (hostId) => {
        const session = this.store?.getWorkspaceSession?.(hostId)
        return session ? [session] : []
      }
    )
    return collectParentSessionBoundCleanupTargets(parentSessionIds, {
      leaves: this.leaves.values(),
      ptysById: this.ptysById,
      topology: this.ptySurfaceTopology(),
      paneOfPty: (pty) => this.paneOfPty(pty),
      getWorkspaceSessionForWorktree: (worktreeId) =>
        this.getWorkspaceSessionForWorktree(worktreeId),
      workspaceSessions,
      issuePtyHandle: (pty) => this.issuePtyHandle(pty),
      issueLeafHandle: (leaf) => this.issueHandle(leaf)
    })
  }

  closeParentSessionBoundTerminal(
    target: ParentSessionBoundCleanupTarget
  ): Promise<ParentSessionBoundCloseResult> {
    return executeParentSessionBoundClose(target, {
      closeTerminal: (handle) => this.closeTerminal(handle),
      closeTerminalTab: (handle) => this.closeTerminalTab(handle),
      closeSavedTab: async (worktreeId, tabId) => {
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          const remoteSessionId =
            this.getWorkspaceSessionForWorktree(worktreeId)?.remoteSessionIdsByTabId?.[tabId]
          const dormant =
            remoteSessionId && parseAppSshPtyId(remoteSessionId) ? [remoteSessionId] : []
          const reply = await this.applyLayoutCommand({
            type: 'closeTabs',
            workspace: worktreeId,
            tabIds: [tabId],
            refusePinned: true,
            recordClose: 'user'
          })
          const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
          if (refusal) {
            return { closed: false, refusalReason: refusal }
          }
          if (dormant.length > 0) {
            const stop = await this.stopExplicitlyClosedTabPtys(dormant, dormant[0]!)
            if (!stop.stopped) {
              return { closed: false, refusalReason: 'dormant-ssh-not-stopped' }
            }
          }
          return { closed: true }
        }
        const outcome = await this.closeMobileSessionTab(`id:${worktreeId}`, tabId, {
          person: HOST_STATE_PERSON,
          reason: 'user'
        })
        return outcome.refusalReason
          ? { closed: false, refusalReason: outcome.refusalReason }
          : { closed: true }
      },
      getLivePtyForHandle: (handle) => this.getLivePtyForHandle(handle),
      closeMobileSessionTab: (ws, tabId, opts) =>
        this.closeMobileSessionTab(ws, tabId, { person: HOST_STATE_PERSON, ...opts }),
      removeTeamForLeaderHandle: (handle) => this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    })
  }

  /** `inventories`, shared across one sweep's calls, lists each host once instead of once per call. */
  async inspectTerminalProcessIncarnationLiveness(
    processIncarnation: string,
    serializedHostScope: string | null,
    inventories?: Map<string, Promise<WorkerTerminalHostInventory | null>>
  ): Promise<'live' | 'exited' | 'unverifiable'> {
    const structuredSessionId = sessionIdFromStructuredWorkerIncarnation(processIncarnation)
    if (structuredSessionId) {
      // Structured sessions have no PTY; consult durable records through /clear successors. The in-memory registry vanishes at settlement, so absence there proves no exit.
      return observeStructuredWorker({ sessionId: structuredSessionId }).status
    }
    const hostScope = parseWorkerTerminalHostScope(serializedHostScope)
    if (!hostScope) {
      return 'unverifiable'
    }
    const hostId =
      hostScope.kind === 'ssh' ? toSshExecutionHostId(hostScope.targetId) : LOCAL_EXECUTION_HOST_ID
    let listing = inventories?.get(hostId) ?? null
    if (!listing) {
      listing = this.listHostInventoryForExitProof(hostId)
      if (listing) {
        inventories?.set(hostId, listing)
      }
    }
    // A remote host may not have rebooted with this one; locally, a PTY from an earlier boot is gone whoever owned it.
    const startedInEarlierBoot = async (): Promise<boolean> =>
      hostScope.kind !== 'ssh' &&
      localWorkerTerminalStartedInEarlierBoot(
        this.getOrchestrationDbIfAvailable(),
        processIncarnation,
        await readSystemBootId()
      )
    const inventory = listing ? await listing : null
    if (!inventory) {
      return (await startedInEarlierBoot()) ? 'exited' : 'unverifiable'
    }
    // Check live matches and authoritative daemon listings first so live in-process PTYs never touch SQLite.
    const direct = classifyIndexedWorkerTerminalProcessIncarnation(
      processIncarnation,
      inventory.index,
      !inventory.inProcessOwner
    )
    if (direct !== 'unverifiable' || !inventory.inProcessOwner) {
      return direct
    }
    // This process's own provider can vouch only for PTYs it saw exit; others may live in a daemon it never reached.
    const absenceProvesExit =
      this.inProcessWorkerExits.has(this.getOrchestrationDbIfAvailable(), processIncarnation) ||
      (await startedInEarlierBoot())
    return classifyIndexedWorkerTerminalProcessIncarnation(
      processIncarnation,
      inventory.index,
      absenceProvesExit
    )
  }

  /** An SSH relay answers only for its own host; locally, the provider that answered decides what silence means. */
  private listHostInventoryForExitProof(
    hostId: ExecutionHostId
  ): Promise<WorkerTerminalHostInventory | null> | null {
    const controller = this.ptyController
    const listed =
      hostId === LOCAL_EXECUTION_HOST_ID
        ? controller?.listLocalProcessesForExitProof?.()
        : controller?.listProcesses?.(hostId).then((processes) => ({
            processes,
            inProcessOwner: false
          }))
    if (!listed) {
      return null
    }
    return withTimeoutResult(listed, PTY_CONTROLLER_LIST_TIMEOUT_MS).then((result) =>
      result.ok
        ? {
            index: indexWorkerTerminalProcesses(result.value.processes),
            inProcessOwner: result.value.inProcessOwner
          }
        : null
    )
  }

  recordInProcessPtyExit(processIncarnation: string): void {
    this.inProcessWorkerExits.record(this.getOrchestrationDbIfAvailable(), processIncarnation)
  }

  protected getTerminalTopologyRevision(worktreeId: string): number {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    return (
      this.getWorkspaceSessionForWorktree(worktreeId)?.terminalTopologyRevisionByRepoId?.[repoId] ??
      this.terminalTopologyRevisionByRepoId.get(repoId) ??
      0
    )
  }

  async adoptTerminalOrphans(
    request: RuntimeTerminalOrphanAdoptionRequest
  ): Promise<RuntimeTerminalOrphanAdoptionResult> {
    if (request.claims.length === 0) {
      throw new Error('terminal_orphan_claims_required')
    }
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(request.worktree)
    return this.runWorktreeTerminalMutation(workspace.id, async () => {
      const resolvedWorkspace = workspace.folderWorkspace
        ? this.folderWorkspaceToResolvedWorktree(workspace.folderWorkspace)
        : await this.resolveGitWorktreeSelector(`id:${workspace.id}`)
      const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
        [resolvedWorkspace],
        workspace.id,
        undefined,
        workspace.connectionId ?? null
      )
      if (!inventory) {
        throw new Error('terminal_liveness_unavailable')
      }
      return this.adoptTerminalOrphansFromInventoryUnderMutation(
        request,
        workspace,
        inventory,
        'client'
      )
    })
  }
}
