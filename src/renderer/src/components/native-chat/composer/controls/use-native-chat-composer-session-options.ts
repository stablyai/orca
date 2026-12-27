import { useNativeChatSessionOptionCommand } from '../../session/options/terminal/use-native-chat-session-option-command'
import { useNativeChatSessionOptions } from '../../session/options/terminal/use-native-chat-session-options'
import type { NativeChatComposerProps } from '../native-chat-composer-types'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'
import type { NativeChatPtySessionOptionsSurface } from '../../../../../../shared/native-chat/input/session-options/native-chat-pty-session-options'
import { nativeChatCommandOpensTerminal } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useCallback } from 'react'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'

type ComposerSessionOptionsArgs = Pick<
  NativeChatComposerProps,
  | 'agent'
  | 'terminalTabId'
  | 'targetPtyId'
  | 'paneKey'
  | 'onSlashCommand'
  | 'onSubmitted'
  | 'onSwitchToTerminal'
  | 'structuredTransport'
> &
  Pick<
    Parameters<typeof useNativeChatSessionOptionCommand>[0],
    'disabled' | 'resolveTarget' | 'readTerminalDraft'
  >

export function useNativeChatComposerSessionOptions({
  agent,
  disabled,
  onSlashCommand,
  onSubmitted,
  readTerminalDraft,
  resolveTarget,
  terminalTabId,
  targetPtyId,
  onSwitchToTerminal,
  paneKey,
  structuredTransport
}: ComposerSessionOptionsArgs): {
  /** What a PTY command send needs from the session options. */
  ptyCommandRouting: {
    isDispatchingSessionOption: boolean
    sessionOptionsSurface: NativeChatPtySessionOptionsSurface | null
    /** Once a command's Enter is out: records it, and switches to Terminal if it opens a TUI screen. */
    onCommandSent: (command: string, delivery: NativeChatSendHandle) => void
  }
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
} {
  const { dispatch, isDispatching } = useNativeChatSessionOptionCommand({
    agent,
    disabled,
    onSlashCommand,
    onSubmitted,
    readTerminalDraft,
    resolveTarget
  })
  const pty = useNativeChatSessionOptions({
    agent,
    terminalTabId,
    targetPtyId,
    dispatchCommand: dispatch,
    onAgentPicker: onSwitchToTerminal,
    paneKey
  })
  const surface = pty.surface
  // The surface can be rebuilt before Enter; a stale one would record without updating the shown pills.
  const recordOutgoingCommand = useLatestHandler(
    (command: string, sentPtyId: string | null, sentSurface: typeof surface) =>
      (sentPtyId === targetPtyId ? surface : sentSurface)?.recordOutgoingCommand(command)
  )
  const onCommandSent = useCallback(
    (command: string, delivery: NativeChatSendHandle) => {
      // Why: leaving the chat cancels pending writes, and a cancelled /clear must not hide history the agent keeps.
      void delivery.outcome?.then((outcome) => {
        if (outcome !== 'submitted') {
          return
        }
        onSlashCommand?.(command)
        recordOutgoingCommand(command, targetPtyId, surface)
        if (onSwitchToTerminal && nativeChatCommandOpensTerminal(agent, command)) {
          onSwitchToTerminal()
        }
      })
    },
    [agent, onSlashCommand, onSwitchToTerminal, recordOutgoingCommand, surface, targetPtyId]
  )
  return {
    ptyCommandRouting: {
      isDispatchingSessionOption: isDispatching,
      sessionOptionsSurface: pty.surface,
      onCommandSent
    },
    surface: structuredTransport?.optionsSurface ?? pty.surface,
    snapshot: structuredTransport?.optionSnapshot ?? pty.snapshot
  }
}
