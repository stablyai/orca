import { isPtyLocked } from '@/lib/pane-manager/mobile-driver-state'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { useAppStore } from '@/store'
import { isPaneReplaying } from '@/lib/pane-manager/terminal-replay/replay-guard'
import { terminalRendersInlineImages } from '@/lib/pane-manager/terminal-rendering/pane-inline-images'
import { CONPTY_DA1_RESPONSE_WITHOUT_SIXEL } from '#shared/terminal/protocol/queries/conpty-device-attributes'
import {
  createDiscardedPixelSizeQueryResponder,
  type DiscardedOutputPlace,
  installTerminalCapabilityReplyHandlers,
  type TerminalCapabilityReplies
} from '../../emulation/terminal-capability-replies'
import { resolveTerminalInlineImagesEnabled } from '#shared/terminal/images/terminal-inline-images-settings'
import { PROGRAM_STATUS_RUNTIME_CAPABILITY } from '#shared/program-status/protocol'
import { readCachedRuntimeEnvironmentCapability } from '../../../../runtime/rpc/compatibility/runtime-compatibility-cache'

export type PaneCapabilityReplies = {
  canSendDesktopQueryReply: () => boolean
  sendDesktopQueryReplyImmediate: (data: string) => boolean
  terminalCapabilityRepliesDisposable: TerminalCapabilityReplies
  respondToDiscardedPixelSizeQueries: (data: string, place?: DiscardedOutputPlace) => void
}

export function bindDesktopCapabilityReplyGate(
  session: PaneCapabilityReplies & Pick<ConnectPanePtySession, 'transport'>
): void {
  session.canSendDesktopQueryReply = (): boolean => {
    const ptyId = session.transport.getPtyId()
    return !ptyId || !isPtyLocked(ptyId)
  }
  // Capability handlers bypass onData; mobile ownership must silence desktop replies here too.
  session.sendDesktopQueryReplyImmediate = (data: string): boolean =>
    session.canSendDesktopQueryReply() && session.transport.sendInputImmediate(data)
}

type PaneCapabilityRepliesSession = PaneSessionBase &
  PaneCapabilityReplies &
  Pick<
    ConnectPanePtySession,
    'shouldAnswerPaneOscColorQueries' | 'runtimeEnvironmentId' | 'isNativeWindowsConpty'
  >

export function installPaneCapabilityReplies(session: PaneCapabilityRepliesSession): void {
  session.terminalCapabilityRepliesDisposable = installTerminalCapabilityReplyHandlers({
    terminal: session.pane.terminal,
    parser: session.pane.terminal.parser,
    // Send query replies immediately to beat raw-mode read windows; remote input debounce can corrupt late replies (#7329).
    sendInput: session.sendDesktopQueryReplyImmediate,
    isReplaying: () => isPaneReplaying(session.deps.replayingPanesRef, session.pane.id),
    // Advertise Sixel only after decoder attachment; enabled settings can precede lazy load or survive a failed load.
    sixelSupported: () =>
      resolveTerminalInlineImagesEnabled(useAppStore.getState().settings?.terminalInlineImages) &&
      terminalRendersInlineImages(session.pane.terminal),
    skipOscColorQueryReplies: () => !session.shouldAnswerPaneOscColorQueries(),
    answerProgramStatusQueries: () =>
      !session.runtimeEnvironmentId ||
      readCachedRuntimeEnvironmentCapability(
        session.runtimeEnvironmentId,
        PROGRAM_STATUS_RUNTIME_CAPABILITY
      ) === true,
    ...(session.isNativeWindowsConpty ? { da1Response: CONPTY_DA1_RESPONSE_WITHOUT_SIXEL } : {})
  })
  session.respondToDiscardedPixelSizeQueries = createDiscardedPixelSizeQueryResponder(
    session.pane.terminal,
    session.sendDesktopQueryReplyImmediate,
    () => session.terminalCapabilityRepliesDisposable.replyPrimaryDeviceAttributesQuery()
  )
}
