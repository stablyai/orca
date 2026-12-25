import { useCallback, type MutableRefObject } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  sendMobileNativeChatMessageWithOutcome,
  type MobileNativeChatSendOutcome
} from '../../composer/delivery/mobile-native-chat-send'
import {
  acquireMobileNativeChatTerminalWrite,
  releaseMobileNativeChatTerminalWrite
} from '../../composer/delivery/mobile-native-chat-terminal-write-lock'

export function sendMobileNativeChatPermissionResponse(args: {
  client: RpcClient
  terminal: string
  deviceToken: string | null
  text: string
  requireStartupDialog?: string
}): Promise<MobileNativeChatSendOutcome> {
  // Why: approval choices are already complete terminal control sequences;
  // appending Return changes both numbered choices and Escape denial.
  return sendMobileNativeChatMessageWithOutcome({
    client: args.client,
    terminal: args.terminal,
    text: args.text,
    enter: false,
    requireWriteSettlement: true,
    ...(args.requireStartupDialog !== undefined
      ? { requireStartupDialog: args.requireStartupDialog }
      : {}),
    ...(args.deviceToken ? { mobileClient: { id: args.deviceToken, type: 'mobile' as const } } : {})
  })
}

export function useMobileNativeChatPermissionSend(args: {
  client: RpcClient | null
  enabled: boolean
  handleRef: MutableRefObject<string | null>
  deviceTokenRef: MutableRefObject<string | null>
  onSendError: (message: string) => void
}): (text: string, requireStartupDialog?: string) => Promise<boolean> {
  return useCallback(
    async (text: string, requireStartupDialog?: string): Promise<boolean> => {
      const terminal = args.handleRef.current
      if (!args.client || !terminal || !args.enabled) {
        args.onSendError(
          translate(
            'chat.promptSend.responseNotSentDisconnected',
            'Response not sent (disconnected)'
          )
        )
        return false
      }
      // A choice keystroke must not interleave into a mid-flight composed write
      // (image paste, paced answer) on the same PTY.
      if (!acquireMobileNativeChatTerminalWrite(terminal)) {
        args.onSendError(translate('chat.promptSend.responseNotSent', 'Response not sent'))
        return false
      }
      // Do not heal stale input through active overlays: they swallow clears but still acknowledge writes, consuming the marker without clearing the paste.
      let outcome: MobileNativeChatSendOutcome
      try {
        outcome = await sendMobileNativeChatPermissionResponse({
          client: args.client,
          terminal,
          deviceToken: args.deviceTokenRef.current,
          text,
          ...(requireStartupDialog !== undefined ? { requireStartupDialog } : {})
        })
      } finally {
        releaseMobileNativeChatTerminalWrite(terminal)
      }
      if (outcome === 'unknown') {
        // Why: the response may have been delivered (ack lost / path cutover) —
        // a definite "not sent" would invite a double answer.
        args.onSendError(
          translate(
            'chat.promptSend.responseUnconfirmed',
            'Response unconfirmed — check chat before retrying'
          )
        )
      } else if (outcome === 'rejected') {
        args.onSendError(translate('chat.promptSend.responseNotSent', 'Response not sent'))
      }
      return outcome === 'accepted'
    },
    [args.client, args.deviceTokenRef, args.enabled, args.handleRef, args.onSendError]
  )
}
