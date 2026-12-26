import {
  replayIntoTerminal,
  replayIntoTerminalAsync
} from '@/lib/pane-manager/terminal-replay/replay-guard'
import { terminalOutputPrefersRenderRefresh } from '@/lib/pane-manager/terminal-rendering/terminal-complex-script'
import {
  buildPostReplayLiveAgentReattachReset,
  POST_REPLAY_DEAD_TUI_RESET,
  POST_REPLAY_MODE_RESET,
  POST_REPLAY_REATTACH_RESET,
  POST_REPLAY_LIVE_TUI_RESET,
  buildKittyKeyboardRestore
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { buildFreshShellViewportSequence } from '../../../../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import {
  getTerminalScrollIntentKind,
  markTerminalFollowOutput
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import { deferTerminalGeometryMutationDuringRebuild } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent-rebuild'

import type { FreshSpawnOptions } from '../startup/fresh-spawn-types'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneSessionBase } from '../pane-session-field-groups'

const TERMINAL_RENDERER_RISK_SCAN_TAIL_CHARS = 256

export type FreshSpawnFollowReset = {
  resetFreshSpawnFollowOutput: () => void
  foregroundRendererRiskOutputPrefersRenderRefresh: (data: string) => boolean
  foregroundRefreshRiskScanTail?: string
  writeReplayData: (data: string) => void
  writeReplayDataAsync: (data: string) => Promise<void>
  writeInputModeGround: (data: string) => void
  writeReplayEpilogue: (
    profile: string,
    write?: (data: string) => void | Promise<void>
  ) => void | Promise<void>
  chooseReattachReplayReset: (
    payload: string,
    ownerProcessEnded?: boolean,
    isAlternateScreen?: boolean,
    terminalOwner?: 'shell',
    imageTitle?: string
  ) => string
  writeFreshShellViewport: (rows?: number) => void
  prepareFreshShellViewportForSpawn: (options: FreshSpawnOptions) => void
}

export type FreshSpawnFollowResetSession = PaneSessionBase &
  FreshSpawnFollowReset &
  Pick<
    ConnectPanePtySession,
    | 'cancelFreshSpawnFollowReset'
    | 'freshSpawnFollowResetDisposables'
    | 'idleCursorReset'
    | 'shouldRefreshForegroundSynchronously'
    | 'kittyKeyboardModes'
    | 'shouldPreserveAgentReattachModes'
    | 'windowsPtyModel'
  >

/** Follow-output reset, replay writes, and the fresh-shell viewport. */
export function bindFreshSpawnFollowReset(session: FreshSpawnFollowResetSession): void {
  session.resetFreshSpawnFollowOutput = (): void => {
    session.cancelFreshSpawnFollowReset()
    markTerminalFollowOutput(session.pane.terminal)
    let nativeFollowResetComplete = false
    const tryResetNativeFollow = (): void => {
      if (
        session.disposed ||
        getTerminalScrollIntentKind(session.pane.terminal) !== 'followOutput' ||
        deferTerminalGeometryMutationDuringRebuild(
          session.pane.terminal,
          'fresh-spawn-follow-reset',
          tryResetNativeFollow
        )
      ) {
        return
      }
      try {
        session.pane.terminal.scrollToBottom()
        nativeFollowResetComplete = true
        session.cancelFreshSpawnFollowReset()
      } catch (err) {
        if (!(err instanceof TypeError && /dimensions/.test(err.message))) {
          session.cancelFreshSpawnFollowReset()
          throw err
        }
      }
    }
    tryResetNativeFollow()
    if (!nativeFollowResetComplete) {
      // Detached xterm viewports may reject scrolling; retry natively at first render/resize.
      session.freshSpawnFollowResetDisposables = [
        session.pane.terminal.onRender(tryResetNativeFollow),
        session.pane.terminal.onResize(tryResetNativeFollow)
      ]
    }
  }

  function trailingIncompleteCsiSequence(data: string): string {
    const escapeIndex = data.lastIndexOf('\x1b')
    if (escapeIndex === -1) {
      return ''
    }
    const tail = data.slice(escapeIndex)
    if (tail === '\x1b') {
      return tail
    }
    if (!tail.startsWith('\x1b[')) {
      return ''
    }
    for (let index = 2; index < tail.length; index++) {
      const code = tail.charCodeAt(index)
      if (code >= 0x40 && code <= 0x7e) {
        return ''
      }
    }
    // Keep oversized escape prefixes intact; suffix slicing would lose the CSI introducer needed by the next scan.
    return tail.slice(0, TERMINAL_RENDERER_RISK_SCAN_TAIL_CHARS)
  }

  session.foregroundRendererRiskOutputPrefersRenderRefresh = function (data: string): boolean {
    if (!data) {
      return false
    }
    const scanData = session.foregroundRefreshRiskScanTail
      ? `${session.foregroundRefreshRiskScanTail}${data}`
      : data
    const prefersRefresh = terminalOutputPrefersRenderRefresh(scanData)
    session.foregroundRefreshRiskScanTail = trailingIncompleteCsiSequence(scanData)
    return prefersRefresh
  }

  // Hold replay guard through xterm’s parse callback so queued query replies cannot leak into shell stdin.
  session.writeReplayData = (data: string): void => {
    // Drain old background bytes before replay so deferred writes cannot overwrite the new image.
    flushTerminalOutput(session.pane.terminal)
    data = session.idleCursorReset.processOutput(data)
    replayIntoTerminal(session.pane, session.deps.replayingPanesRef, data, {
      breadcrumbIdentity: {
        tabId: session.deps.tabId,
        worktreeId: session.deps.worktreeId,
        ptyId: session.transport.getPtyId()
      },
      shouldRefreshViewportSynchronously: session.shouldRefreshForegroundSynchronously,
      shouldReleaseRenderPause: () => session.deps.isVisibleRef.current
    })
  }

  session.writeReplayDataAsync = (data: string): Promise<void> => {
    // Rebuild WebGL after replay parses, rather than when it is merely queued.
    flushTerminalOutput(session.pane.terminal)
    data = session.idleCursorReset.processOutput(data)
    return replayIntoTerminalAsync(session.pane, session.deps.replayingPanesRef, data, {
      breadcrumbIdentity: {
        tabId: session.deps.tabId,
        worktreeId: session.deps.worktreeId,
        ptyId: session.transport.getPtyId()
      },
      shouldRefreshViewportSynchronously: session.shouldRefreshForegroundSynchronously,
      shouldReleaseRenderPause: () => session.deps.isVisibleRef.current
    })
  }

  // Why one writer: the kitty mirror and xterm must parse every renderer-originated mode byte alike.
  session.writeInputModeGround = (data: string): void => {
    session.kittyKeyboardModes.scan(data)
    session.writeReplayData(data)
  }

  /**
   * Writes a post-replay reset ending in the mirror's Kitty flags, through the
   * mirror first. The restore is built after scanning the profile because its
   * `?1049l` moves both records to the other screen's slot.
   */
  session.writeReplayEpilogue = (
    profile: string,
    write: (data: string) => void | Promise<void> = session.writeReplayData
  ): void | Promise<void> => {
    session.kittyKeyboardModes.scan(profile)
    const kitty = buildKittyKeyboardRestore(session.kittyKeyboardModes.snapshotFlags)
    session.kittyKeyboardModes.scan(kitty)
    return write(`${profile}${kitty}`)
  }

  /** Picks the post-replay reset profile for a reattach; the caller writes it via writeReplayEpilogue. */
  session.chooseReattachReplayReset = (
    payload: string,
    ownerProcessEnded = false,
    isAlternateScreen?: boolean,
    terminalOwner?: 'shell',
    imageTitle?: string
  ): string => {
    // Cold restore replaces the dead process despite persisted agent titles/status; clear stale mouse/focus/paste modes before the fresh shell (#12101).
    if (ownerProcessEnded) {
      return POST_REPLAY_MODE_RESET
    }
    if (terminalOwner === 'shell') {
      return (isAlternateScreen ?? session.kittyKeyboardModes.isAlternateScreen)
        ? POST_REPLAY_DEAD_TUI_RESET
        : POST_REPLAY_REATTACH_RESET
    }
    if (session.shouldPreserveAgentReattachModes(imageTitle)) {
      return buildPostReplayLiveAgentReattachReset(payload)
    }
    // Alt-screen panes can be live unrecognized TUIs; keep the mouse and focus modes the replay restored (#8291).
    return (isAlternateScreen ?? session.kittyKeyboardModes.isAlternateScreen)
      ? POST_REPLAY_LIVE_TUI_RESET
      : POST_REPLAY_REATTACH_RESET
  }

  session.writeFreshShellViewport = (rows = session.pane.terminal.rows): void => {
    // A remote owner whose OS has not arrived yet may be ConPTY; blanking is safe for either.
    const ownerIsConpty = session.windowsPtyModel?.ownerUsesConpty() !== false
    session.writeReplayData(buildFreshShellViewportSequence(rows, ownerIsConpty))
  }

  session.prepareFreshShellViewportForSpawn = (options: FreshSpawnOptions): void => {
    if (options.forceBlankRestoredViewport && !isTerminalBlank(session.pane.terminal)) {
      session.writeFreshShellViewport()
    }
  }
}

/** Nothing on screen or in scrollback, and the cursor home: no content or stale position to fix. */
export function isTerminalBlank(terminal: ManagedPane['terminal']): boolean {
  const buffer = terminal.buffer.active
  if (buffer.baseY > 0 || buffer.cursorX > 0 || buffer.cursorY > 0) {
    return false
  }
  for (let row = 0; row < terminal.rows; row += 1) {
    if (buffer.getLine(row)?.translateToString(true)) {
      return false
    }
  }
  return true
}
