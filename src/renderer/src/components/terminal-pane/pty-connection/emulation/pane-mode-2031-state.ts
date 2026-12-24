import { useAppStore } from '@/store/index'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import {
  resolveTerminalColorSchemeMode,
  scanMode2031ReplyDecision,
  INITIAL_MODE_2031_REPLY_SCAN_STATE,
  type TerminalColorSchemeMode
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
    const ptyId = session.transport.getPtyId()
    const mode = mode2031ToldOnSubscribe(ptyId)
    // Seed the told mode so unrelated appearance reapply cannot masquerade as a theme flip.
    session.deps.paneMode2031Ref.current.set(session.pane.id, true)
    session.deps.paneLastThemeModeRef.current.set(session.pane.id, mode)
    notePtyMode2031Delivered(ptyId, mode)
  }
}

/** A new subscription is told nothing (#9993), so the current mode is what it holds. A repeat of one that stood
 *  across this pane's remount keeps the mode its program was last told: catch-up still owes the flips it missed. */
function mode2031ToldOnSubscribe(ptyId: string | null): TerminalColorSchemeMode {
  return (
    getPtyMode2031Delivered(ptyId) ??
    resolveTerminalColorSchemeMode(useAppStore.getState().settings, getSystemPrefersDark())
  )
}

/** Moves the pane's DECRQM answer where its output has reached: bytes queued before the call (main read them
 *  earlier) parse first and answer in their own order, bytes written later parse after it. A later status write
 *  cancels one still waiting. With no live xterm pipeline it moves now. */
function setMode2031StatusAfterQueuedOutput(
  session: ConnectPanePtySession,
  subscribed: boolean
): void {
  session.mode2031StatusWrites += 1
  const write = session.mode2031StatusWrites
  const terminal = session.pane.terminal
  if (!terminal || isTerminalWritePipelineCertifiedDead(terminal)) {
    session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(subscribed)
    return
  }
  const ptyId = session.transport.getPtyId()
  flushTerminalOutput(terminal)
  // A synchronous barrier callback, so no later write parses between the barrier and the answer moving.
  writeXtermParseBarrier(terminal, () => {
    if (
      !session.disposed &&
      session.transport.getPtyId() === ptyId &&
      session.mode2031StatusWrites === write
    ) {
      session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(subscribed)
    }
  })
}

/** Status writes outside the parser that take effect now: a gated xterm parses no bytes to order them against. */
function setMode2031StatusNow(session: ConnectPanePtySession, subscribed: boolean): void {
  session.mode2031StatusWrites += 1
  session.terminalCapabilityRepliesDisposable?.setMode2031Subscribed(subscribed)
}

function bindPaneMode2031Restore(session: ConnectPanePtySession): void {
  // Reattach, remount, reveal and reload start from an empty registry; the PTY owner's state, which saw every byte, re-seeds it.
  session.restoreMode2031Subscription = function (ptyId: string, subscribed: boolean): void {
    if (session.disposed || session.transport.getPtyId() !== ptyId) {
      return
    }
    const paneId = session.pane.id
    // A remounted xterm never parsed the subscribe bytes; its DECRQM answer follows the owner's state from the
    // image on, while older output still queued for this xterm (a ?2031l among it) parses before it.
    setMode2031StatusAfterQueuedOutput(session, subscribed)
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
  // A restore that yields to newer decisions still repaints over bytes this xterm never parses (they are
  // discarded), so its DECRQM answer takes the pane's state, which those decisions already moved.
  session.syncMode2031StatusToPane = function (): void {
    setMode2031StatusAfterQueuedOutput(
      session,
      session.deps.paneMode2031Ref.current.get(session.pane.id) === true
    )
  }
}

export function bindPaneMode2031Reset(session: ConnectPanePtySession): void {
  session.clearPaneMode2031State = function (): void {
    session.deps.paneMode2031Ref.current.delete(session.pane.id)
    session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
    setMode2031StatusNow(session, false)
    // Drop partial CSI tails on PTY replacement so unrelated streams cannot form a fabricated sequence.
    session.mode2031ReplyScanState = INITIAL_MODE_2031_REPLY_SCAN_STATE
  }
}

export function bindHiddenPaneMode2031Facts(session: ConnectPanePtySession): void {
  // DECRQM answers set outside the parser; the newest wins over one still waiting for queued output.
  session.mode2031StatusWrites = 0
  // Bytes or facts seen after a snapshot was requested are newer than its 2031 state.
  session.mode2031LiveDecisions = 0
  // Gated panes see no subscription bytes; visible panes take facts too so a fact lagging their byte scan converges. Never replies (#9993).
  session.handleMode2031SubscribeFact = (): void => {
    const ptyId = session.transport.getPtyId()
    if (session.disposed || !ptyId) {
      return
    }
    // Newer than a snapshot still in flight; a gated pane's scanner never counts these bytes.
    session.mode2031LiveDecisions += 1
    const mode = mode2031ToldOnSubscribe(ptyId)
    if (!session.deps.paneMode2031Ref.current.get(session.pane.id)) {
      notePtyMode2031Delivered(ptyId, mode)
    }
    session.deps.recordPaneMode2031Subscription?.(session.pane.id, mode)
    // A gated xterm never parses the bytes, so its DECRQM answer learns the subscription from the fact;
    // a visible one already tracks them in parse order, which a fact can overtake.
    if (session.isHiddenDeliveryGateManagedPty(ptyId) || session.remoteOutputGatedPtyId === ptyId) {
      setMode2031StatusNow(session, true)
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
    session.mode2031LiveDecisions += 1
    session.deps.paneMode2031Ref.current.delete(session.pane.id)
    session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
    // Main sends a chunk's facts before its bytes: a visible xterm's parser applies the withdrawal after any
    // query ahead of it in the chunk.
    if (session.isHiddenDeliveryGateManagedPty(ptyId) || session.remoteOutputGatedPtyId === ptyId) {
      setMode2031StatusNow(session, false)
    }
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
    // Bytes main read before retiring can still wait in this pane's writer; a ?2031h among them parses first.
    setMode2031StatusAfterQueuedOutput(session, false)
    forgetPtyMode2031Delivered(session.transport.getPtyId())
  }
  bindPaneMode2031Restore(session)
}
