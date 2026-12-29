import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useCallback, useEffect, useRef } from 'react'
import type { terminalInputSend } from '../host-operations/mobile-terminal-operations'
import { MobileTerminalInputSender } from '../input-delivery/mobile-terminal-input-sender'
import {
  epoch,
  refused,
  type TerminalInputEnqueueOptions
} from '../input-delivery/mobile-terminal-input-owner'
import { TERMINAL_ORDERED_INPUT_CAPABILITY } from '../../../../src/shared/terminal/input/terminal-ordered-input'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'

export function useMobileSessionTerminalInputSenders(
  scope: Pick<
    MobileSessionGroups,
    'route' | 'connection' | 'streams' | 'hostSettings' | 'liveInput'
  >,
  visibleHandle: string | null
) {
  const { client, clientId } = scope.connection
  const { hostId, worktreeId } = scope.route
  const { terminalRefs } = scope.streams
  const { terminalScrollOnUserInput } = scope.hostSettings
  const orderedInputSupported = useRouteCapability(TERMINAL_ORDERED_INPUT_CAPABILITY)
  const inputSender = useRef(new MobileTerminalInputSender()).current
  const prepareHandle = orderedInputSupported && scope.liveInput.canCompose ? visibleHandle : null
  const cancelAll = useCallback(() => {
    inputSender.cancelAll()
    terminalRefs.current.forEach((ref) => ref.resetPredictiveEcho?.())
  }, [inputSender, terminalRefs])
  useEffect(() => cancelAll, [client, clientId, hostId, worktreeId, cancelAll])
  useEffect(() => {
    if (!client) {
      return
    }
    let generation = epoch(client)
    let path = client.getActivePath?.()
    const reconcile = () => {
      const nextGeneration = epoch(client)
      const nextPath = client.getActivePath?.()
      // A physical cutover can publish connected again without an intervening disconnect.
      if (client.getState() !== 'connected' || generation !== nextGeneration || path !== nextPath) {
        cancelAll()
      }
      generation = nextGeneration
      path = nextPath
      if (prepareHandle && clientId) {
        inputSender.prepare(client, prepareHandle, clientId)
      }
    }
    const unsubscribe = client.onStateChange(reconcile)
    const unpath = client.onConnectionPathChange?.(reconcile)
    let disposed = false
    // Skip superseded mounts before opening a host session.
    queueMicrotask(() => {
      if (!disposed) {
        reconcile()
      }
    })
    return () => {
      disposed = true
      unsubscribe()
      unpath?.()
    }
  }, [client, clientId, hostId, worktreeId, prepareHandle, inputSender, cancelAll])
  const sendTerminalOrderedInput = useCallback(
    (
      rpc: Parameters<typeof terminalInputSend.request>[0],
      params: Parameters<typeof terminalInputSend.request>[1],
      options?: Parameters<typeof terminalInputSend.request>[2],
      enqueue?: TerminalInputEnqueueOptions
    ) =>
      !client || rpc !== client
        ? Promise.resolve(refused(params.terminal))
        : inputSender.request(client, params, options, orderedInputSupported, enqueue),
    [client, inputSender, orderedInputSupported]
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
      if (!client || rpc !== client || chunks.length === 0) {
        return Promise.resolve(chunks.map((chunk) => refused(chunk.terminal)))
      }
      if (terminalScrollOnUserInput) {
        terminalRefs.current.get(chunks[0].terminal)?.scrollToBottom()
      }
      return inputSender.requestSequence(client, chunks, options, orderedInputSupported)
    },
    [client, inputSender, orderedInputSupported, terminalRefs, terminalScrollOnUserInput]
  )
  const cancelPendingScroll = useCallback(
    (handle: string) => inputSender.cancelPendingScroll(handle),
    [inputSender]
  )
  return {
    sendTerminalOrderedInput,
    sendTerminalUserInput,
    sendTerminalUserInputChunks,
    cancelPendingScroll
  }
}
