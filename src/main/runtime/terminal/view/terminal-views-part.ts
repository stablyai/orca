import type { RuntimeTerminalDriverState } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isDrivingInputKind,
  type TerminalInputKind
} from '#shared/terminal/input/terminal-input-kind'
import { isUntypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import type { RuntimeTerminalAttention } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { LegacyPhoneResize } from '../layout/legacy-phone-resize'
import type { MobileDisplayModes } from '../layout/mobile-display-modes'
import type { MobileSubscribeOptions } from '../layout/phone-terminal-fit'
import type { RemoteDesktopTerminalFloor } from '../layout/remote-desktop-terminal-floor'
import type { PtyLayoutState, TerminalResizeEvent } from '../layout/terminal-layout-state'
import type { TerminalSizeControl } from '../layout/terminal-size-control'
import type { TerminalFitEvent } from '../layout/terminal-size-events'
import { readRunTerminalClientUse } from '../lifecycle/run-terminal-client-use'
import { shouldForwardHeadlessTerminalQueryReply } from '../output/headless-terminal-query-reply-policy'
import {
  shouldHostPaneAnswerPtyQueries,
  shouldModelAnswerHiddenPtyQueries
} from '../output/terminal-model-query-authority'
import type { RemoteTerminalViewers } from './remote-terminal-viewers'
import type { RuntimeTerminalViewSubscribers } from './runtime-terminal-view-subscribers'
import { forgetDeviceTheme } from './terminal-view-attribute-store'
import { createTerminalViewControls } from './terminal-view-controls'
import type { TerminalViews, TerminalViewsDeps } from './terminal-views-contract'
import { readWindowTerminalFits, type WindowTerminalFits } from './window-terminal-fits'

export class TerminalViewsPart implements TerminalViews {
  readonly terminalDrivers: RuntimeTerminalDriverController
  readonly remoteDesktopFloor: RemoteDesktopTerminalFloor
  readonly mobileDisplayModes: MobileDisplayModes
  readonly terminalSizes: TerminalSizeControl
  readonly terminalViewSubscribers: RuntimeTerminalViewSubscribers
  /** Remote views consume raw bytes even with a hidden desktop; resync daemon marks so those streams are never thinned. */
  onRemoteTerminalViewPresenceChanged: ((ptyId: string) => void) | null = null

  private readonly remoteViewers: RemoteTerminalViewers
  private readonly legacyPhoneResize: LegacyPhoneResize

  constructor(private readonly deps: TerminalViewsDeps) {
    const controls = createTerminalViewControls(deps, (ptyId) => this.notifyPresenceChanged(ptyId))
    this.terminalDrivers = controls.terminalDrivers
    this.remoteDesktopFloor = controls.remoteDesktopFloor
    this.mobileDisplayModes = controls.mobileDisplayModes
    this.terminalSizes = controls.terminalSizes
    this.terminalViewSubscribers = controls.terminalViewSubscribers
    this.remoteViewers = controls.remoteViewers
    this.legacyPhoneResize = controls.legacyPhoneResize
  }

  releaseFit(ptyId: string): void {
    if (!this.terminalSizes.records.fitOverrides.delete(ptyId)) {
      return
    }
    if (this.deps.records.isOwnerPtyId(ptyId)) {
      this.deps.window.notifier?.terminalFitOverrideChanged(ptyId, 'desktop-fit', 0, 0)
    }
    this.terminalSizes.events.notifyFit(ptyId, 'desktop-fit', 0, 0)
  }

  readTerminalClientUse(ptyId: string): 'used' | 'unused' | 'unknown' {
    return readRunTerminalClientUse(
      this.deps.records.terminalRunFacts,
      (id) => this.hasRawTerminalViewSubscriber(id),
      ptyId
    )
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

  reclaimTerminalForDesktop(ptyId: string): Promise<boolean> {
    return this.terminalSizes.desktopTakeBack.reclaim(ptyId)
  }

  setMobileDisplayMode(ptyId: string, mode: 'auto' | 'desktop'): void {
    this.mobileDisplayModes.choose(ptyId, mode)
    const { paneOfPty, ptysById } = this.deps.records
    this.mobileDisplayModes.setPanePinnedDesktop(
      paneOfPty(ptysById.get(ptyId)).paneKey,
      mode === 'desktop'
    )
  }

  getMobileDisplayMode(ptyId: string): 'auto' | 'desktop' {
    return this.mobileDisplayModes.get(ptyId)
  }

  applyMobileDisplayMode(ptyId: string): Promise<boolean> {
    return this.terminalSizes.phoneFloor.applyDisplayMode(ptyId)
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

  onClientDisconnected(clientId: string): void {
    this.deps.commands().files.terminalArtifacts.revokeTerminalFileGrantsForClient(clientId)
    this.terminalSizes.phoneDepartures.disconnect(clientId)
    this.remoteViewers.reportFocusLost(clientId)
    forgetDeviceTheme(clientId)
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
  getAllTerminalFitOverrides(): WindowTerminalFits {
    return readWindowTerminalFits(this.deps, this.terminalSizes, this.remoteDesktopFloor)
  }

  getAllTerminalDrivers(): Map<string, RuntimeTerminalDriverState> {
    return new Map(
      [...this.terminalDrivers.getAll()].filter(([ptyId]) => this.deps.records.isOwnerPtyId(ptyId))
    )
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

  // One-shot viewport RPCs have no disconnect cleanup, so this may only refresh a floor some stream owns.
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

  shouldForwardTerminalQueryReply(ptyId: string, reply: string): boolean {
    return shouldForwardHeadlessTerminalQueryReply(
      this.deps.records.ptysById.get(ptyId)?.launchAgent ??
        this.deps.agents.getPaneAgentForTuiIdle(ptyId),
      reply
    )
  }

  shouldAnswerQueriesForLiveChunk(ptyId: string): boolean {
    return shouldModelAnswerHiddenPtyQueries({
      ptyId,
      settings: this.deps.host.store?.getSettings(),
      hasRemoteViewSubscriber: this.hasRemoteTerminalViewSubscriber(ptyId)
    })
  }

  /** True when this PTY's queries go unanswered unless its single receiving remote view answers them. */
  isSoleRemoteTerminalQueryOwner(ptyId: string): boolean {
    return (
      this.terminalViewSubscribers.remoteAnsweringQueriesCount(ptyId) === 1 &&
      shouldModelAnswerHiddenPtyQueries({
        ptyId,
        settings: this.deps.host.store?.getSettings(),
        hasRemoteViewSubscriber: false
      })
    )
  }

  answerYieldedTerminalQueries(ptyId: string, statelessQueryData: string): void {
    this.deps.screens.headlessLiveOutput.answerYieldedQueries(ptyId, statelessQueryData)
  }

  registerRemoteTerminalViewSubscriber(
    ...args: Parameters<RemoteTerminalViewers['register']>
  ): () => void {
    return this.remoteViewers.register(...args)
  }

  getTerminalAttention(ptyId: string): RuntimeTerminalAttention {
    return this.remoteViewers.attention(ptyId)
  }

  isMobileTerminalQueryReplyAuthority(ptyId: string, clientId: string): boolean {
    return this.remoteViewers.isPhoneReplyAuthority(ptyId, clientId)
  }

  /** Mark a raw-output viewer without transferring terminal query authority. */
  registerRawTerminalViewSubscriber(ptyId: string): () => void {
    return this.terminalViewSubscribers.registerRaw(ptyId)
  }

  /** Raw stream presence prevents provider thinning without changing reply ownership. */
  hasRawTerminalViewSubscriber(ptyId: string): boolean {
    return this.terminalViewSubscribers.hasRaw(ptyId)
  }

  /** A pane or remote view uses this PTY; main's own ingestion stream does not count. */
  hasTerminalViewer(ptyId: string): boolean {
    return (
      this.deps.records.getLeavesForPty(ptyId).length > 0 ||
      this.hasRawTerminalViewSubscriber(ptyId)
    )
  }

  hasRemoteTerminalViewSubscriber(ptyId: string): boolean {
    return this.terminalViewSubscribers.hasRemoteAnsweringQueries(ptyId)
  }

  subscribeToDriverChanges(
    ptyId: string,
    listener: (driver: RuntimeTerminalDriverState) => void
  ): () => void {
    return this.terminalDrivers.subscribe(ptyId, listener)
  }

  private notifyPresenceChanged(ptyId: string): void {
    try {
      this.onRemoteTerminalViewPresenceChanged?.(ptyId)
    } catch (err) {
      console.error('[runtime] remote view presence listener threw', { ptyId, err })
    }
  }
}
