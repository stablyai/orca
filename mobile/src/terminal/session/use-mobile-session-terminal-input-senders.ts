import { useCallback, useEffect, useRef } from 'react'
import type { terminalInputSend } from '../host-operations/mobile-terminal-operations'
import { MobileTerminalInputSender } from '../input-delivery/mobile-terminal-input-sender'
import {
  refused,
  type TerminalInputEnqueueOptions
} from '../input-delivery/mobile-terminal-input-owner'
import { TERMINAL_ORDERED_INPUT_CAPABILITY } from '../../../../src/shared/terminal/input/terminal-ordered-input'
import { useRouteCapability } from '../../worktree/execution-hosts/use-workspace-client'
import type { MobileSessionTabSwitchingModel } from '../../session/tabs/use-mobile-session-tab-switching'

export function useMobileSessionTerminalInputSenders(
  scope: Pick<
    MobileSessionTabSwitchingModel,
    'client' | 'hostId' | 'worktreeId' | 'terminalRefs' | 'readOnlyTerminalHandleRef'
  > & {
    terminalScrollOnUserInput: boolean
  }
) {
  const {
    client,
    hostId,
    worktreeId,
    terminalRefs,
    readOnlyTerminalHandleRef,
    terminalScrollOnUserInput
  } = scope
  const orderedInputSupported = useRouteCapability(TERMINAL_ORDERED_INPUT_CAPABILITY)
  const inputSender = useRef(new MobileTerminalInputSender()).current
  useEffect(() => {
    const cancelAll = () => {
      inputSender.cancelAll()
      terminalRefs.current.forEach((ref) => ref.resetPredictiveEcho?.())
    }
    const unsubscribe = client?.onStateChange((state) => state !== 'connected' && cancelAll())
    const unpath = client?.onConnectionPathChange?.(cancelAll)
    return () => {
      unsubscribe?.()
      unpath?.()
      cancelAll()
    }
  }, [client, hostId, worktreeId, inputSender, terminalRefs])
  const sendTerminalOrderedInput = useCallback(
    (
      rpc: Parameters<typeof terminalInputSend.request>[0],
      params: Parameters<typeof terminalInputSend.request>[1],
      options?: Parameters<typeof terminalInputSend.request>[2],
      enqueue?: TerminalInputEnqueueOptions
    ) =>
      !client || rpc !== client || params.terminal === readOnlyTerminalHandleRef.current
        ? Promise.resolve(refused(params.terminal))
        : inputSender.request(client, params, options, orderedInputSupported, enqueue),
    [client, inputSender, orderedInputSupported, readOnlyTerminalHandleRef]
  )
  const sendTerminalUserInput = useCallback<typeof terminalInputSend.request>(
    (client, params, options) => {
      if (terminalScrollOnUserInput) {
        terminalRefs.current.get(params.terminal)?.scrollToBottom()
      }
      return sendTerminalOrderedInput(client, params, options)
    },
    [terminalRefs, sendTerminalOrderedInput, terminalScrollOnUserInput]
  )
  const sendTerminalUserInputChunks = useCallback(
    (
      rpc: Parameters<typeof terminalInputSend.request>[0],
      chunks: readonly Parameters<typeof terminalInputSend.request>[1][],
      options?: Parameters<typeof terminalInputSend.request>[2]
    ) => {
      if (
        !client ||
        rpc !== client ||
        chunks.length === 0 ||
        chunks.some((chunk) => chunk.terminal === readOnlyTerminalHandleRef.current)
      ) {
        return Promise.resolve(chunks.map((chunk) => refused(chunk.terminal)))
      }
      if (terminalScrollOnUserInput) {
        terminalRefs.current.get(chunks[0].terminal)?.scrollToBottom()
      }
      return inputSender.requestSequence(client, chunks, options, orderedInputSupported)
    },
    [
      client,
      inputSender,
      orderedInputSupported,
      terminalRefs,
      terminalScrollOnUserInput,
      readOnlyTerminalHandleRef
    ]
  )
  return { sendTerminalOrderedInput, sendTerminalUserInput, sendTerminalUserInputChunks }
}
