import type { RuntimeTerminalDriverState } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeFileCommandSurface } from '../../construction/runtime-file-command-surface'
import type { MobileSubscribeOptions } from './phone-terminal-fit'
import type { WindowLayoutCommand } from './runtime-layout-apply'
import { OrcaRuntimeWithGetOrchestrationDispatchAuthority } from '../output/terminal-orchestration-authority'
import type { PtyLayoutState, TerminalResizeEvent } from './terminal-layout-state'
import { TerminalSizeControl } from './terminal-size-control'
import type { TerminalFitEvent } from './terminal-size-events'
import { MobileDisplayModes } from './mobile-display-modes'
import { LegacyPhoneResize } from './legacy-phone-resize'
import { shouldHostPaneAnswerPtyQueries } from '../output/terminal-model-query-authority'
import { isDrivingInputKind } from '#shared/terminal/input/terminal-input-kind'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { isUntypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'

import '../../rpc/methods/orchestration/structured-workers/orchestration-structured-worker-lifecycle'

/** Holds the one owner of terminal sizes, under the names the RPC methods and IPC handlers call. */
export abstract class OrcaRuntimeWithTerminalSizes extends OrcaRuntimeWithGetOrchestrationDispatchAuthority {
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  declare revokeTerminalFileGrantsForClient: RuntimeFileCommandSurface['revokeTerminalFileGrantsForClient']

  // A phone must not shrink a terminal it only views where several clients share it: a headless
  // host's (fixed for the process, so no PTY's mode flips) or a teammate's own. Input or a fit claims it.
  protected readonly mobileDisplayModes = new MobileDisplayModes({
    defaultsToDesktop: (ptyId) => this.graphAuthority.servesHeadless || this.isTeammatePtyId(ptyId),
    isPhonePresent: (ptyId) =>
      this.terminalSizes.phones.isActive(ptyId) ||
      this.terminalSizes.phones.softLeavers.has(ptyId) ||
      this.terminalSizes.records.fitOverrides.has(ptyId)
  })

  protected readonly terminalSizes = new TerminalSizeControl(
    {
      getStore: () => this.store,
      getTerminalSize: (ptyId) => this.getTerminalSize(ptyId),
      resizePty: (ptyId, cols, rows) => this.ptyController?.resize?.(ptyId, cols, rows),
      resizeHeadlessTerminal: (ptyId, cols, rows) => this.headlessModels.resize(ptyId, cols, rows),
      savedPaneGrid: (ptyId) => this.savedPaneGrid(ptyId),
      applyLayoutCommand: (command) => this.applyLayoutCommand(command),
      windowShows: (ptyId) => this.isOwnerPtyId(ptyId),
      getNotifier: () => this.notifier,
      phonesChanged: (ptyId) => this.notifyRemoteTerminalViewPresenceChanged(ptyId)
    },
    {
      drivers: this.terminalDrivers,
      remoteDesktops: this.remoteDesktopFloor,
      displayModes: this.mobileDisplayModes
    }
  )

  private readonly legacyPhoneResize = new LegacyPhoneResize(
    this.terminalSizes,
    this.mobileDisplayModes,
    this.terminalDrivers,
    (ptyId) => this.getTerminalSize(ptyId)
  )

  private savedPaneGrid(ptyId: string) {
    const pty = this.ptysById.get(ptyId)
    const pane = pty && parsePaneKey(this.paneOfPty(pty).paneKey ?? '')
    if (!pane) {
      return undefined
    }
    const session = this.getWorkspaceSessionForWorktree(pty.worktreeId)
    return session?.terminalLayoutsByTabId?.[pane.tabId]?.lastGridsByLeafId?.[pane.leafId]
  }

  getLayout(ptyId: string): PtyLayoutState | null {
    return this.terminalSizes.records.layouts.get(ptyId) ?? null
  }

  subscribeToTerminalResize(
    ptyId: string,
    listener: (event: TerminalResizeEvent) => void
  ): () => void {
    return this.terminalSizes.events.subscribeToResize(ptyId, listener)
  }

  subscribeToFitOverrideChanges(
    ptyId: string,
    listener: (event: TerminalFitEvent) => void
  ): () => void {
    return this.terminalSizes.events.subscribeToFit(ptyId, listener)
  }

  notePaneStartGrid(ptyId: string, grid: { cols: number; rows: number }, keepSaved: boolean): void {
    this.terminalSizes.phoneFits.notePaneStartGrid(ptyId, grid, keepSaved)
  }

  flushPaneGrids(): Promise<void> | null {
    return this.terminalSizes.phoneFits.flush()
  }

  getMobileAutoRestoreFitMs(): number | null {
    return this.terminalSizes.phoneFits.getAutoRestoreMs()
  }

  setMobileAutoRestoreFitMs(ms: number | null): number | null {
    return this.terminalSizes.phoneFits.setAutoRestoreMs(ms)
  }

  onExternalPtyResize(ptyId: string, cols: number, rows: number): void {
    this.terminalSizes.desktopPanes.onExternalResize(ptyId, cols, rows)
  }

  recordRendererGeometry(ptyId: string, cols: number, rows: number): void {
    this.terminalSizes.desktopPanes.recordMeasured(ptyId, cols, rows)
  }

  isResizeSuppressed(): boolean {
    return this.terminalSizes.records.isResizeSuppressed()
  }

  updateDesktopViewport(ptyId: string, viewport: { cols: number; rows: number }): Promise<boolean> {
    return this.terminalSizes.desktopPanes.updateViewport(ptyId, viewport)
  }

  reclaimTerminalForDesktop(ptyId: string): Promise<boolean> {
    return this.terminalSizes.desktopTakeBack.reclaim(ptyId)
  }

  setMobileDisplayMode(ptyId: string, mode: 'auto' | 'desktop'): void {
    this.mobileDisplayModes.choose(ptyId, mode)
    const paneKey = this.paneOfPty(this.ptysById.get(ptyId)).paneKey
    if (paneKey) {
      if (mode === 'desktop') {
        this.pinnedDesktopDisplayModePaneKeys.add(paneKey)
      } else {
        this.pinnedDesktopDisplayModePaneKeys.delete(paneKey)
      }
    }
  }

  getMobileDisplayMode(ptyId: string): 'auto' | 'desktop' {
    return this.mobileDisplayModes.get(ptyId)
  }

  applyMobileDisplayMode(ptyId: string): Promise<boolean> {
    return this.terminalSizes.phoneFloor.applyDisplayMode(ptyId)
  }

  mobileTookFloor(
    ptyId: string,
    clientId: string,
    previousFloor?: RuntimeTerminalDriverState,
    isCurrent?: () => boolean
  ): Promise<void> {
    return this.terminalSizes.phoneFloor.takeFloor(ptyId, clientId, previousFloor, isCurrent)
  }

  updateMobileViewport(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number },
    claim = false
  ): Promise<{ updated: boolean; applied: boolean }> {
    return this.terminalSizes.phoneFloor.updateViewport(ptyId, clientId, viewport, claim)
  }

  handleMobileSubscribe(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean> {
    return this.terminalSizes.phoneFit.subscribe(ptyId, clientId, viewport, options)
  }

  handleMobileUnsubscribe(ptyId: string, clientId: string): void {
    this.terminalSizes.phoneDepartures.unsubscribe(ptyId, clientId)
  }

  canReleaseMobilePresence(ptyId: string, clientId: string, owner: AbortSignal): boolean {
    return this.terminalSizes.phones.canReleasePresence(ptyId, clientId, owner)
  }

  isMobileSubscriberActive(ptyId: string): boolean {
    return this.terminalSizes.phones.isActive(ptyId)
  }

  updateMobileSubscriberViewport(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number }
  ): void {
    this.terminalSizes.phones.updateViewport(ptyId, clientId, viewport)
  }

  markMobileActor(ptyId: string, clientId: string): void {
    this.terminalSizes.phones.noteActed(ptyId, clientId)
    this.terminalDrivers.set(ptyId, { kind: 'mobile', clientId })
  }

  /** The device's streams and phone presence go before its focus is reported lost. */
  onClientDisconnected(clientId: string): void {
    this.revokeTerminalFileGrantsForClient(clientId)
    this.terminalSizes.phoneDepartures.disconnect(clientId)
    this.remoteViewers.reportFocusLost(clientId)
  }

  resizeForClient(
    ...args: Parameters<LegacyPhoneResize['resize']>
  ): ReturnType<LegacyPhoneResize['resize']> {
    return this.legacyPhoneResize.resize(...args)
  }

  getTerminalFitOverride(ptyId: string) {
    return this.terminalSizes.records.fitOverrides.get(ptyId) ?? null
  }

  /** The window's hydration reads: only terminals it shows. */
  getAllTerminalFitOverrides(): Map<
    string,
    { mode: 'mobile-fit' | 'remote-desktop-fit'; cols: number; rows: number }
  > {
    const result = new Map<
      string,
      { mode: 'mobile-fit' | 'remote-desktop-fit'; cols: number; rows: number }
    >()
    for (const [ptyId, override] of this.terminalSizes.records.fitOverrides) {
      if (!this.isOwnerPtyId(ptyId)) {
        continue
      }
      result.set(ptyId, { mode: override.mode, cols: override.cols, rows: override.rows })
    }
    for (const ptyId of this.remoteDesktopFloor.ownerPtyIds()) {
      if (result.has(ptyId) || !this.isOwnerPtyId(ptyId)) {
        continue
      }
      const size = this.getTerminalSize(ptyId)
      if (size) {
        result.set(ptyId, { mode: 'remote-desktop-fit', ...size })
      }
    }
    return result
  }

  getAllTerminalDrivers(): Map<string, RuntimeTerminalDriverState> {
    return new Map([...this.terminalDrivers.getAll()].filter(([ptyId]) => this.isOwnerPtyId(ptyId)))
  }

  getDriver(ptyId: string): RuntimeTerminalDriverState {
    return this.terminalDrivers.get(ptyId)
  }

  /** The host's own pane shows this PTY and answers its queries; a desktop view's replies are dropped. */
  isHostPaneTerminalQueryOwner(ptyId: string): boolean {
    return shouldHostPaneAnswerPtyQueries(ptyId, this.getDriver(ptyId).kind === 'mobile')
  }

  isRemoteDesktopResizeDriven(ptyId: string): boolean {
    return this.remoteDesktopFloor.isResizeDriven(ptyId)
  }

  getRemoteDesktopFitHold(
    ptyId: string,
    subscriptionKey: string
  ): { mode: 'remote-desktop-fit' | 'desktop-fit'; cols: number; rows: number } {
    return this.remoteDesktopFloor.getFitHold(ptyId, subscriptionKey)
  }

  recordRemoteDesktopHostReclaimTarget(ptyId: string, cols: number, rows: number): void {
    this.remoteDesktopFloor.recordHostReclaimTarget(ptyId, cols, rows)
  }

  // Why: attachment only records geometry. Passive hydration/reconnect must not
  // steal the shared PTY from the desktop where the user is actively working.
  async updateRemoteDesktopViewer(
    ptyId: string,
    subscriptionKey: string,
    clientId: string,
    cols: number,
    rows: number,
    claim = true
  ): Promise<boolean> {
    return this.remoteDesktopFloor.updateViewer(ptyId, subscriptionKey, clientId, cols, rows, claim)
  }

  claimRemoteDesktopHost(ptyId: string, cols: number, rows: number): Promise<boolean> {
    return this.remoteDesktopFloor.claimHost(ptyId, cols, rows)
  }

  noteRemoteDesktopHostInput(ptyId: string, inputKind: TerminalInputKind, data: string): void {
    if (isDrivingInputKind(inputKind) && !isUntypedTerminalInput(data)) {
      this.remoteDesktopFloor.noteHostInput(ptyId)
    }
  }

  unregisterRemoteDesktopViewer(ptyId: string, subscriptionKey: string): Promise<boolean> {
    return this.unregisterRemoteDesktopViewers(ptyId, [subscriptionKey])
  }

  unregisterRemoteDesktopViewers(
    ptyId: string,
    subscriptionKeys: Iterable<string>
  ): Promise<boolean> {
    return this.remoteDesktopFloor.unregisterViewers(ptyId, subscriptionKeys)
  }

  // One-shot viewport RPCs have no disconnect cleanup; refresh only stream-owned floors or host width would remain pinned after departure.
  refreshRemoteDesktopViewer(
    ptyId: string,
    clientId: string,
    cols: number,
    rows: number,
    claim = false
  ): Promise<boolean> {
    return this.remoteDesktopFloor.refreshViewer(ptyId, clientId, cols, rows, claim)
  }

  beginMobileInputFloor(
    ptyId: string,
    clientId: string
  ): { commit: () => Promise<void>; rollback: () => void } | null {
    return this.terminalDrivers.beginMobileInputFloor(ptyId, clientId)
  }
}
