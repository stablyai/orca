import { useAppStore } from '@/store/index'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import {
  resolveTerminalColorSchemeMode,
  scanMode2031ReplyDecision,
  INITIAL_MODE_2031_REPLY_SCAN_STATE
} from '../../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import { maybePushMode2031Flip } from '../../emulation/terminal-mode-2031-replies'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { isTerminalWritePipelineCertifiedDead } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import {
  forgetPtyMode2031Delivered,
  getPtyMode2031Delivered,
  notePtyMode2031Delivered
} from '../../emulation/pty-mode-2031-delivery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export function bindLivePaneMode2031Observation(session: ConnectPanePtySession): void {
  // DECSET 2031 subscribes silently; late replies paint junk after fish withdraws it (#9993). Scan raw chunks because xterm batching hides per-chunk subscription state.
  session.observeLiveMode2031Chunk = function (data: string): void {
    // Gate-managed PTYs never see these bytes; main's '2031-subscribe' fact records them.
    if (session.isHiddenDeliveryGateManagedPty(session.transport.getPtyId())) {
      return
    }
    const result = scanMode2031ReplyDecision(session.mode2031ReplyScanState, data)
    session.mode2031ReplyScanState = result.state
    if (result.decision !== null) {
      session.mode2031LiveDecisions += 1
    }
    if (result.decision === 'unsubscribed') {
      session.deps.paneMode2031Ref.current.delete(session.pane.id)
      session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
      forgetPtyMode2031Delivered(session.transport.getPtyId())
    }
    // A repeated DECSET must not overwrite a report still owed after a hold or outage.
    if (
      result.decision !== 'subscribed' ||
      session.deps.paneMode2031Ref.current.get(session.pane.id)
    ) {
      return
    }
    const mode = resolveTerminalColorSchemeMode(
      useAppStore.getState().settings,
      getSystemPrefersDark()
    )
    // Seed the current mode so unrelated appearance reapply cannot masquerade as a theme flip.
    session.deps.paneMode2031Ref.current.set(session.pane.id, true)
    session.deps.paneLastThemeModeRef.current.set(session.pane.id, mode)
    notePtyMode2031Delivered(session.transport.getPtyId(), mode)
  }
}

function bindPaneMode2031Restore(session: ConnectPanePtySession): void {
  // Reattach, remount, reveal and reload start from an empty registry; the PTY owner's state, which saw every byte, re-seeds it.
  session.restoreMode2031Subscription = function (ptyId: string, subscribed: boolean): void {
    if (session.disposed || session.transport.getPtyId() !== ptyId) {
      return
    }
    const paneId = session.pane.id
    // A remounted xterm never parsed the subscribe bytes; its DECRQM answer follows the owner's state.
    session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(subscribed)
    if (!subscribed) {
      session.deps.paneMode2031Ref.current.delete(paneId)
      session.deps.paneLastThemeModeRef.current.delete(paneId)
      forgetPtyMode2031Delivered(ptyId)
      return
    }
    if (!session.deps.paneMode2031Ref.current.get(paneId)) {
      session.deps.paneMode2031Ref.current.set(paneId, true)
      // Not a new subscribe (#9993 stays silent for those): a flip may have passed while unseen.
      // Unknown delivery (reload, subscribed out of this window's sight) reads as owed.
      const delivered = getPtyMode2031Delivered(ptyId)
      if (delivered) {
        session.deps.paneLastThemeModeRef.current.set(paneId, delivered)
      } else {
        session.deps.paneLastThemeModeRef.current.delete(paneId)
      }
    }
    // Gated (disconnected, another viewer's fit) leaves the report owed for connect/release.
    session.catchUpMode2031()
  }
}

export function bindPaneMode2031Reset(session: ConnectPanePtySession): void {
  session.clearPaneMode2031State = function (): void {
    session.deps.paneMode2031Ref.current.delete(session.pane.id)
    session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
    session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(false)
    // Drop partial CSI tails on PTY replacement so unrelated streams cannot form a fabricated sequence.
    session.mode2031ReplyScanState = INITIAL_MODE_2031_REPLY_SCAN_STATE
  }
}

/** Bytes main read before it retired the subscriber can still wait in this pane's writer; a ?2031h among them would
 *  re-arm DECRQM when parsed. Clear the answer again once they have, unless a fact has set it since. */
function retireMode2031StatusAfterQueuedOutput(session: ConnectPanePtySession): void {
  const terminal = session.pane.terminal
  if (!terminal || isTerminalWritePipelineCertifiedDead(terminal)) {
    return
  }
  const ptyId = session.transport.getPtyId()
  const factsAtRetirement = session.mode2031StatusFacts
  flushTerminalOutput(terminal)
  // A synchronous barrier callback, so live bytes written after the retirement parse after it.
  writeXtermParseBarrier(terminal, () => {
    if (
      !session.disposed &&
      session.transport.getPtyId() === ptyId &&
      session.mode2031StatusFacts === factsAtRetirement
    ) {
      session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(false)
    }
  })
}

export function bindHiddenPaneMode2031Facts(session: ConnectPanePtySession): void {
  // Facts that subscribed this pane's DECRQM answer outside its parser; a deferred retirement must not undo a newer one.
  session.mode2031StatusFacts = 0
  // Bytes or facts seen after a snapshot was requested are newer than its 2031 state.
  session.mode2031LiveDecisions = 0
  // Gated panes see no subscription bytes; visible panes take facts too so a fact lagging their byte scan converges. Never replies (#9993).
  session.handleMode2031SubscribeFact = (): void => {
    const ptyId = session.transport.getPtyId()
    if (session.disposed || !ptyId) {
      return
    }
    const mode = resolveTerminalColorSchemeMode(
      useAppStore.getState().settings,
      getSystemPrefersDark()
    )
    if (!session.deps.paneMode2031Ref.current.get(session.pane.id)) {
      notePtyMode2031Delivered(ptyId, mode)
    }
    session.deps.recordPaneMode2031Subscription?.(session.pane.id, mode)
    // A gated xterm never parses the bytes, so its DECRQM answer learns the subscription from the fact;
    // a visible one already tracks them in parse order, which a fact can overtake.
    if (session.isHiddenDeliveryGateManagedPty(ptyId) || session.remoteOutputGatedPtyId === ptyId) {
      session.mode2031StatusFacts += 1
      session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(true)
    }
  }
  // Report a mode change skipped while the stream was down or another viewer held the grid (#10913).
  session.catchUpMode2031 = (): void => {
    maybePushMode2031Flip(
      session.pane.id,
      resolveTerminalColorSchemeMode(useAppStore.getState().settings, getSystemPrefersDark()),
      session.transport,
      session.deps.paneMode2031Ref.current,
      session.deps.paneLastThemeModeRef.current
    )
  }
  // Facts retire gated subscriptions, and visible ones a slower snapshot restored; otherwise theme replies reach the replacement shell (#9993).
  session.handleMode2031UnsubscribeFact = (): void => {
    const ptyId = session.transport.getPtyId()
    if (session.disposed || !ptyId) {
      return
    }
    session.deps.paneMode2031Ref.current.delete(session.pane.id)
    session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
    session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(false)
    forgetPtyMode2031Delivered(ptyId)
  }
  // Main read another process in front of the subscriber (it exited or the shell took over); its bytes never withdrew.
  session.handleMode2031RetiredFact = (): void => {
    if (session.disposed) {
      return
    }
    // Newer than any snapshot still in flight, which must not restore what main just retired.
    session.mode2031LiveDecisions += 1
    session.deps.paneMode2031Ref.current.delete(session.pane.id)
    session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
    // Its DECSET may still wait on an unfinished tail; resolved after this it would re-subscribe the pane.
    // The tail stays, so a 2031 sequence split across chunks still resolves.
    session.mode2031ReplyScanState = { ...session.mode2031ReplyScanState, pendingSubscribe: false }
    session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(false)
    forgetPtyMode2031Delivered(session.transport.getPtyId())
    retireMode2031StatusAfterQueuedOutput(session)
  }
  bindPaneMode2031Restore(session)
}
