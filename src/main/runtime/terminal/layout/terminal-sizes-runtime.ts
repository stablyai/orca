import '../../rpc/methods/orchestration/structured-workers/orchestration-structured-worker-lifecycle'
import type { RuntimeTerminalDriverState } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeFileCommandSurface } from '../../construction/runtime-file-command-surface'
import type { MobileSubscribeOptions } from './phone-terminal-fit'
import type { WindowLayoutCommand } from './runtime-layout-apply'
import { OrcaRuntimeWithMarkPtyLivenessUnverifiable } from './terminal-input-floor'
import type { PtyLayoutState, TerminalResizeEvent } from './terminal-layout-state'
import { TerminalSizeControl } from './terminal-size-control'
import type { TerminalFitEvent } from './terminal-size-events'

/** Holds the one owner of terminal sizes, under the names the RPC methods and IPC handlers call. */
export abstract class OrcaRuntimeWithTerminalSizes extends OrcaRuntimeWithMarkPtyLivenessUnverifiable {
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  declare revokeTerminalFileGrantsForClient: RuntimeFileCommandSurface['revokeTerminalFileGrantsForClient']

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
    this.reportFocusLostForDepartedDevice(clientId)
  }
}
