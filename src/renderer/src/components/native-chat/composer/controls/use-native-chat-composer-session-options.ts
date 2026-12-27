import { useNativeChatSessionOptionCommand } from '../../session/options/terminal/use-native-chat-session-option-command'
import { useNativeChatSessionOptions } from '../../session/options/terminal/use-native-chat-session-options'
import type { NativeChatComposerProps } from '../native-chat-composer-types'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'
import type { NativeChatPtySessionOptionsSurface } from '../../../../../../shared/native-chat/input/session-options/native-chat-pty-session-options'
import { nativeChatCommandOpensTerminal } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { useCallback } from 'react'
import { buildModelSwitchConversationActions } from '../../session/options/controls/use-model-switch-cost-guard'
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
    /** Switches to Terminal once a command that opens a TUI screen is in. */
    onCommandSent: (command: string, delivery: NativeChatSendHandle) => void
  }
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
  fieldProps: {
    sessionOptionsSurface: SessionOptionsSurface | null
    sessionOptionsSnapshot: SessionOptionDescriptor[]
    onCompactBeforeSwitch?: () => Promise<boolean>
    onStartFreshBeforeSwitch?: () => Promise<boolean>
  }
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
  const onCommandSent = useCallback(
    (command: string, delivery: NativeChatSendHandle) => {
      if (!onSwitchToTerminal || !nativeChatCommandOpensTerminal(agent, command)) {
        return
      }
      // Why: leaving the chat cancels its pending writes, so switch only once the command is in.
      void delivery.outcome?.then((outcome) => {
        if (outcome === 'submitted') {
          onSwitchToTerminal()
        }
      })
    },
    [agent, onSwitchToTerminal]
  )
  const surface = structuredTransport?.optionsSurface ?? pty.surface
  const snapshot = structuredTransport?.optionSnapshot ?? pty.snapshot
  return {
    ptyCommandRouting: {
      isDispatchingSessionOption: isDispatching,
      sessionOptionsSurface: pty.surface,
      onCommandSent
    },
    surface,
    snapshot,
    fieldProps: {
      sessionOptionsSurface: surface,
      sessionOptionsSnapshot: snapshot,
      ...buildModelSwitchConversationActions(structuredTransport)
    }
  }
}
