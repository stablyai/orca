import { useNativeChatSessionOptionCommand } from '../../session/options/terminal/use-native-chat-session-option-command'
import { useNativeChatSessionOptions } from '../../session/options/terminal/use-native-chat-session-options'
import type { NativeChatComposerProps } from '../native-chat-composer-types'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'
import type { NativeChatPtySessionOptionsSurface } from '../../../../../../shared/native-chat/input/session-options/native-chat-pty-session-options'
import { nativeChatCommandOpensTerminal } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { useLatestHandler } from '@/lib/use-latest-handler'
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
    /** Once a command's Enter is out: records it, and switches to Terminal if it opens a TUI screen. */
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
  // Why: the outcome lands after the Enter delay, when the surface may have been rebuilt or the composer
  // retargeted; record on the surface current then, and only for the terminal the command went to.
  const recordSubmitted = useLatestHandler((sentTo: string | null, command: string) => {
    onSlashCommand?.(command)
    if (sentTo === targetPtyId) {
      pty.surface?.recordOutgoingCommand(command)
    }
    if (onSwitchToTerminal && nativeChatCommandOpensTerminal(agent, command)) {
      onSwitchToTerminal()
    }
  })
  const onCommandSent = useCallback(
    (command: string, delivery: NativeChatSendHandle) => {
      const sentTo = targetPtyId
      // Why: leaving the chat cancels pending writes, and a cancelled /clear must not hide history the agent keeps.
      void delivery.outcome?.then((outcome) => {
        if (outcome === 'submitted') {
          recordSubmitted(sentTo, command)
        }
      })
    },
    [recordSubmitted, targetPtyId]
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
