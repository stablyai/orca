import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { bindAgyTerminalAuthority } from '../../../antigravity/credentials/agy-terminal-authority'
import { orchestrationHostScopeOf } from '../../orchestration/terminal-authority/verify-orchestration-compatibility-caller'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { mainTerminalRegistered } from '../surface/main-terminal-surfaces'
import { assertPaneBoundAtRegistration, isRuntimeHostedWorkspace } from './bind-first-registration'
import type { PtyRecordWriter } from './pty-record-writer'
import type { PtyRegistry, PtyRegistryDeps } from './pty-registry-contract'
import type { PtyRegistrationBinding } from './registered-launches'

/** A replacement process the provider announced before its pane registered it. */
type AnnouncedReplacement = { announced: boolean; isThisProcess: boolean }

/** Takes a new terminal process in: spawned by the host first, then registered to its pane. */
export class PtyRegistrar {
  constructor(
    private readonly deps: PtyRegistryDeps,
    private readonly writer: PtyRecordWriter
  ) {}

  register(
    ...[ptyId, worktreeId, connectionId = null, binding, isWsl]: Parameters<
      PtyRegistry['registerPty']
    >
  ): void {
    const { host, orchestration, ptyHost, layout, tabs, launches, views } = this.deps
    ptyHost.ptyRegistrationClaims.assertNotExited(ptyId, binding?.incarnationId)
    if (this.alreadyExited(ptyId, binding)) {
      return
    }
    ptyHost.invalidateInventory(ptyId, connectionId)
    const replacement = this.retireReplacedProcess(ptyId, binding)
    ptyHost.ptyLiveness.forget(ptyId)
    ptyHost.mainDaemonAttachments.markSpawnPublished(ptyId)

    const paneKey = paneKeyOf(binding)
    views.mobileDisplayModes.restorePinnedDesktopForPane(ptyId, paneKey)
    const awaitsMobileCreate =
      binding && tabs.pendingTerminalCreates.has(`${worktreeId}::${binding.tabId}`)
    const pty = this.writer.record(ptyId, worktreeId, {
      connected: true,
      connectionId,
      ...(awaitsMobileCreate ? { runtimeSessionOwned: true } : {}),
      ...(isWsl !== undefined ? { isWsl } : {}),
      ...(binding?.incarnationId ? { incarnationId: binding.incarnationId } : {})
    })
    if (paneKey) {
      bindAgyTerminalAuthority(paneKey, ptyId)
      this.assertPaneBound(pty, worktreeId, paneKey)
    }
    const hostScope = orchestrationHostScopeOf(pty)
    if (paneKey && binding?.incarnationId && hostScope) {
      orchestration.openedDb?.workerTerminals.retainReplacedWorkerTerminalResources({
        paneKey,
        worktreeId,
        hostScope: JSON.stringify(hostScope),
        processIncarnation: `${ptyId}:${binding.incarnationId}`
      })
    }
    launches.registeredLaunches.record(pty, paneKey, binding)
    ptyHost.ptyRegistrationClaims.settle(ptyId, binding?.incarnationId)
    this.settleReplacement(ptyId, replacement, binding)
    layout.workspaceLayoutReads.invalidateRoutes?.([worktreeId])
    mainTerminalRegistered(host.service, ptyId, worktreeId)
    // A listed pane's pending handle turns ready now, not at the window's next graph change.
    tabs.touchMobileSessionSnapshotsForPty(ptyId)
    if (binding && paneKey) {
      this.publishPane(ptyId, worktreeId, binding)
    }
  }

  noteSpawned(
    ptyId: string,
    incarnationId: PtyIncarnationId | undefined,
    awaitsRegistration: boolean
  ): void {
    const { records, ptyHost, window } = this.deps
    ptyHost.invalidateInventory(ptyId)
    this.fenceAnnouncedReplacement(ptyId, incarnationId)
    ptyHost.ptyLiveness.forget(ptyId)
    ptyHost.forgetPtyStopRequest(ptyId)
    if (awaitsRegistration) {
      ptyHost.ptyRegistrationClaims.noteSpawned(ptyId, incarnationId)
    }
    ptyHost.mainDaemonAttachments.markSpawnPublished(ptyId)
    const pty = this.writer.ensure(ptyId)
    if (pty) {
      if (incarnationId) {
        records.terminalIdentity.setPtyIncarnationId(pty, incarnationId)
      }
      records.terminalIdentity.setPtyConnected(pty, true)
      pty.disconnectedAt = null
    }
    for (const leaf of records.getLeavesForPty(ptyId)) {
      records.terminalIdentity.updateLeafConnected(leaf, true)
      leaf.writable = window.graphStatus === 'ready'
      records.terminalHandles.adoptPreAllocated(leaf)
    }
  }

  /** A relay reattach can finish registering after a stop recorded that same process's exit. */
  private alreadyExited(ptyId: string, binding: PtyRegistrationBinding | undefined): boolean {
    const existing = this.deps.records.ptysById.get(ptyId)
    return (
      binding?.incarnationId !== undefined &&
      existing?.incarnationId === binding.incarnationId &&
      !existing.connected &&
      this.deps.ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited'
    )
  }

  /** Reconnects can register a replacement before the inventory names its handle, so the old aliases go now. */
  private retireReplacedProcess(
    ptyId: string,
    binding: PtyRegistrationBinding | undefined
  ): AnnouncedReplacement {
    const { ptysById, handleByPtyId, providerTerminalHandles, terminalHandleRetirement } =
      this.deps.records
    const incarnationId = binding?.incarnationId
    const known = ptysById.get(ptyId)?.incarnationId
    const fence = providerTerminalHandles.replacementFence(ptyId)
    const isThisProcess =
      fence !== undefined &&
      fence.pendingRegistration &&
      incarnationId !== undefined &&
      fence.incarnationId === incarnationId
    // An unknown record or incarnation proves no replacement.
    const incarnationChanged =
      incarnationId !== undefined && known != null && known !== incarnationId
    if (incarnationChanged || isThisProcess) {
      const handle = binding?.terminalHandle?.trim()
      // A handle allocated for the replacement stays; any other names the old process.
      const belongsToReplacement =
        handle?.startsWith('term_') &&
        handleByPtyId.get(ptyId) === handle &&
        !fence?.staleHandles.has(handle)
      const retired = terminalHandleRetirement.retireAllOfPty(
        ptyId,
        belongsToReplacement ? handle : undefined
      )
      if (incarnationId) {
        providerTerminalHandles.fenceReplaced(ptyId, incarnationId, retired, isThisProcess)
      }
    }
    return { announced: fence !== undefined, isThisProcess }
  }

  private settleReplacement(
    ptyId: string,
    { announced, isThisProcess }: AnnouncedReplacement,
    binding: PtyRegistrationBinding | undefined
  ): void {
    if (!announced) {
      return
    }
    const fence = this.deps.records.providerTerminalHandles.replacementFence(ptyId)
    if (fence && (isThisProcess || !binding?.incarnationId)) {
      fence.pendingRegistration = false
    }
  }

  /** Fences the old process's handles before the pane binds, so the reused id cannot route through them. */
  private fenceAnnouncedReplacement(
    ptyId: string,
    incarnationId: PtyIncarnationId | undefined
  ): void {
    const { ptysById, providerTerminalHandles, terminalHandleRetirement } = this.deps.records
    const existing = ptysById.get(ptyId)
    if (
      !existing ||
      incarnationId === undefined ||
      existing.incarnationId === null ||
      existing.incarnationId === incarnationId
    ) {
      return
    }
    const retired = terminalHandleRetirement.retireAllOfPty(ptyId)
    providerTerminalHandles.fenceReplaced(ptyId, incarnationId, retired, true)
    if (incarnationId) {
      this.writer.clearExitEvidence(existing)
    }
  }

  /** Only a workspace whose layout this host holds binds its panes before they register. */
  private assertPaneBound(
    pty: RuntimePtyWorktreeRecord,
    worktreeId: string,
    paneKey: string
  ): void {
    const { host, sessions, records } = this.deps
    if (
      host.store?.getWorkspaceSession &&
      !isRuntimeHostedWorkspace(sessions.findSessionHostId(worktreeId))
    ) {
      assertPaneBoundAtRegistration(pty.ptyId, paneKey, records.paneOfPty(pty).paneKey)
    }
  }

  /** The spawn proves a pending mobile tab live, so it is shown without waiting for the window's graph (#7587). */
  private publishPane(ptyId: string, worktreeId: string, binding: PtyRegistrationBinding): void {
    const { records, mobileTerminals, recovery } = this.deps
    const handle = binding.terminalHandle?.trim()
    if (handle?.startsWith('term_') && records.handleByPtyId.get(ptyId) !== handle) {
      records.providerTerminalHandles.register(ptyId, handle)
    }
    mobileTerminals.ensureSurfaceForWindowTab(worktreeId, binding.tabId)
    // A restarted pane's resumed agent may have reported before its new process registered.
    recovery.terminalWorkerRestartResume.recheckHeldPanes()
  }
}

function paneKeyOf(binding: PtyRegistrationBinding | undefined): string | null {
  return binding && isValidTerminalTabId(binding.tabId) && isTerminalLeafId(binding.leafId)
    ? makePaneKey(binding.tabId, binding.leafId)
    : null
}
