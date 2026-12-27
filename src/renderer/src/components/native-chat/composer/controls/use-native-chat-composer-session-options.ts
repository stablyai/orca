import { useNativeChatSessionOptionCommand } from '../../session/options/terminal/use-native-chat-session-option-command'
import { useNativeChatSessionOptions } from '../../session/options/terminal/use-native-chat-session-options'
import type { NativeChatComposerProps } from '../native-chat-composer-types'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'
import type { NativeChatPtySessionOptionsSurface } from '../../../../../../shared/native-chat/input/session-options/native-chat-pty-session-options'
import { nativeChatCommandOpensTerminal } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useCallback, useMemo, useState } from 'react'
import type {
  SessionOptionDescriptor,
  SessionOptionSetResult,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { createNativeChatTurnNotedOptionPicksHook } from '#shared/native-chat/input/session-options/use-native-chat-turn-noted-option-picks'

const useNativeChatTurnNotedOptionPicks = createNativeChatTurnNotedOptionPicksHook({
  useCallback,
  useMemo,
  useState
})

const isRefusedSetResult = (result: SessionOptionSetResult): boolean => result.refused === true

const NO_STRUCTURED_SNAPSHOT: SessionOptionDescriptor[] = []
const refuseStructuredOption = (): Promise<never> =>
  Promise.reject(new Error('No structured chat is attached.'))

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
  | 'isWorking'
  | 'turnActive'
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
  structuredTransport,
  isWorking = false,
  turnActive = isWorking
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
    paneKey,
    isWorking: turnActive
  })
  const structuredSurface = structuredTransport?.optionsSurface ?? null
  const structured = useNativeChatTurnNotedOptionPicks({
    scope: structuredTransport?.sessionId ?? null,
    isWorking,
    snapshot: structuredTransport?.optionSnapshot ?? NO_STRUCTURED_SNAPSHOT,
    setOption: structuredSurface?.setOption ?? refuseStructuredOption,
    refused: isRefusedSetResult
  })
  const notingSurface = useMemo(
    () =>
      structuredSurface && {
        ...structuredSurface,
        getSnapshot: () => structured.snapshot,
        setOption: structured.setOption
      },
    [structuredSurface, structured.snapshot, structured.setOption]
  )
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
  return {
    ptyCommandRouting: {
      isDispatchingSessionOption: isDispatching,
      sessionOptionsSurface: pty.surface,
      onCommandSent
    },
    surface: notingSurface ?? pty.surface,
    snapshot: structuredTransport ? structured.snapshot : pty.snapshot
  }
}
