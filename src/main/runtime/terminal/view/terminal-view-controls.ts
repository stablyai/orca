import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getTerminalInputSequenceLedger } from '../../rpc/methods/terminal/terminal-input-sequence-ledger'
import { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import { LegacyPhoneResize } from '../layout/legacy-phone-resize'
import { MobileDisplayModes } from '../layout/mobile-display-modes'
import { RemoteDesktopTerminalFloor } from '../layout/remote-desktop-terminal-floor'
import { TerminalSizeControl } from '../layout/terminal-size-control'
import { RemoteTerminalViewers } from './remote-terminal-viewers'
import { RuntimeTerminalViewSubscribers } from './runtime-terminal-view-subscribers'
import type { TerminalViewsDeps } from './terminal-views-contract'

/** The controllers behind `TerminalViewsPart`, which ask each other who holds a terminal before they act. */
export function createTerminalViewControls(
  deps: TerminalViewsDeps,
  presenceChanged: (ptyId: string) => void
) {
  const { host, window, records, ptyHost, sessions, screens } = deps

  const terminalDrivers = new RuntimeTerminalDriverController({
    notifyChanged: (ptyId, next) => window.notifyWindowOfTerminalDriver(ptyId, next),
    canClaimMobileFloor: (ptyId, clientId) => terminalSizes.phones.isPresent(ptyId, clientId),
    commitMobileFloor: (ptyId, clientId, previousFloor, isCurrent) =>
      terminalSizes.phoneFloor.takeFloor(ptyId, clientId, previousFloor, isCurrent)
  })

  const remoteDesktopFloor = new RemoteDesktopTerminalFloor({
    isMobileDriven: (ptyId) => terminalDrivers.get(ptyId).kind === 'mobile',
    // A preview can reconnect before the phone recreates its live override after host restart.
    isPhoneFitHeld: (ptyId) =>
      terminalSizes.records.fitOverrides.has(ptyId) ||
      !!terminalSizes.phoneFits.savedBaseline(ptyId),
    getTerminalSize: (ptyId) => ptyHost.getTerminalSize(ptyId) ?? null,
    resolveHostTarget: (ptyId) =>
      terminalSizes.phoneFits.savedBaseline(ptyId) ??
      terminalSizes.layouts.resolveDesktopRestoreTarget(ptyId),
    hostShowsTerminal: (ptyId) =>
      window.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID && records.isOwnerPtyId(ptyId),
    applyLayout: async (ptyId, target) => {
      const releaseFreshLayout = terminalSizes.records.freshLayouts.acquire(ptyId)
      try {
        return await terminalSizes.layouts.enqueue(ptyId, target)
      } finally {
        releaseFreshLayout()
      }
    }
  })

  // A phone must not shrink a terminal it only views where several clients share it: a headless
  // host's (fixed for the process, so no PTY's mode flips) or a teammate's own. Input or a fit claims it.
  const mobileDisplayModes = new MobileDisplayModes({
    defaultsToDesktop: (ptyId) =>
      window.graphAuthority.servesHeadless || records.isTeammatePtyId(ptyId),
    isPhonePresent: (ptyId) =>
      terminalSizes.phones.isActive(ptyId) ||
      terminalSizes.phones.softLeavers.has(ptyId) ||
      terminalSizes.records.fitOverrides.has(ptyId)
  })

  const terminalSizes: TerminalSizeControl = new TerminalSizeControl(
    {
      getStore: () => host.store,
      getTerminalSize: (ptyId) => ptyHost.getTerminalSize(ptyId),
      resizePty: (ptyId, cols, rows) => ptyHost.ptyController?.resize?.(ptyId, cols, rows),
      resizeHeadlessTerminal: (ptyId, cols, rows) =>
        screens.headlessModels.resize(ptyId, cols, rows),
      savedPaneGrid,
      applyLayoutCommand: (command) => deps.layout().applyLayoutCommand(command),
      windowShows: (ptyId) => records.isOwnerPtyId(ptyId),
      getNotifier: () => window.notifier,
      phonesChanged: presenceChanged
    },
    {
      drivers: terminalDrivers,
      remoteDesktops: remoteDesktopFloor,
      displayModes: mobileDisplayModes
    }
  )

  const legacyPhoneResize = new LegacyPhoneResize(
    terminalSizes,
    mobileDisplayModes,
    terminalDrivers,
    (ptyId) => ptyHost.getTerminalSize(ptyId)
  )

  function savedPaneGrid(ptyId: string) {
    const pty = records.ptysById.get(ptyId)
    const pane = pty && parsePaneKey(records.paneOfPty(pty).paneKey ?? '')
    if (!pane) {
      return undefined
    }
    const session = sessions.getWorkspaceSessionForWorktree(pty.worktreeId)
    return session?.terminalLayoutsByTabId?.[pane.tabId]?.lastGridsByLeafId?.[pane.leafId]
  }

  const terminalViewSubscribers = new RuntimeTerminalViewSubscribers({
    notifyPresenceChanged: presenceChanged,
    hasMobileSubscribers: (ptyId) => terminalSizes.phones.isActive(ptyId),
    ensureProviderAttach: (ptyId) => ptyHost.mainDaemonAttachments.ensure(ptyId)
  })

  const remoteViewers = new RemoteTerminalViewers(
    {
      hasPty: (ptyId) => records.ptysById.has(ptyId),
      getController: () => ptyHost.ptyController,
      getPhones: () => terminalSizes.phones,
      isPhoneInputDraining: (ptyId, clientId) =>
        getTerminalInputSequenceLedger(host.service).isClosing(ptyId, clientId),
      readLastAttentionInputAt: (ptyId) => records.terminalRunFacts.readLastAttentionInputAt(ptyId)
    },
    terminalViewSubscribers,
    terminalDrivers,
    records.ptyGenerations
  )

  return {
    terminalDrivers,
    remoteDesktopFloor,
    mobileDisplayModes,
    terminalSizes,
    legacyPhoneResize,
    terminalViewSubscribers,
    remoteViewers
  }
}
