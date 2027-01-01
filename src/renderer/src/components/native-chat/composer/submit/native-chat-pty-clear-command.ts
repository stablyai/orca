import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { getVerifiedNativeChatCommands } from '#shared/native-chat/input/commands/native-chat-agent-profiles'
import { emitNativeChatMessageSent } from '@/lib/agent-session/telemetry/native-chat-telemetry'
import { registerNativeChatClearTarget } from '@/store/native-chat/mounted-composers/native-chat-clear-target'
import {
  backendChatDelivery,
  sendNativeChatMessage,
  sendNativeChatTypedCommand,
  type NativeChatSendHandle
} from '../../session/terminal/send/native-chat-runtime-send'
import type { NativeChatSendLifecycle } from '../../session/terminal/send/use-native-chat-send-lifecycle'
import {
  nativeChatComposerTargetIsRemote,
  type NativeChatResolvedTarget
} from './native-chat-composer-target'

export type NativeChatPtyClearTargetConfig = {
  rootRef: RefObject<HTMLElement | null>
  isActive: boolean
}

export type NativeChatPtyClearDispatchArgs = {
  agent: AgentType
  disabled: boolean
  held: boolean
  isWorking: boolean
  isDispatchingSessionOption: boolean
  resolveTarget: () => NativeChatResolvedTarget | null
  trackPendingSend: NativeChatSendLifecycle['trackPendingSend']
  onCommandSent: (command: string, delivery: NativeChatSendHandle) => void
  onSubmitted?: () => void
}

export function supportsNativeChatPtyClear(agent: AgentType): boolean {
  return getVerifiedNativeChatCommands(agent).some((entry) => entry.name === 'clear')
}

export function canDispatchNativeChatPtyClear(
  args: Pick<
    NativeChatPtyClearDispatchArgs,
    'agent' | 'disabled' | 'held' | 'isWorking' | 'isDispatchingSessionOption' | 'resolveTarget'
  > & { isActive: boolean }
): boolean {
  return (
    args.isActive &&
    !args.disabled &&
    !args.held &&
    !args.isWorking &&
    !args.isDispatchingSessionOption &&
    supportsNativeChatPtyClear(args.agent) &&
    args.resolveTarget() !== null
  )
}

/** Dispatches `/clear` directly over the PTY command path without modifying composer draft text. */
export function dispatchNativeChatPtyClear(
  args: NativeChatPtyClearDispatchArgs & { isActive: boolean }
): boolean {
  if (!canDispatchNativeChatPtyClear(args)) {
    return false
  }
  const target = args.resolveTarget()
  if (!target) {
    return false
  }
  const delivery =
    args.agent === 'codex'
      ? sendNativeChatTypedCommand(target.ptyId, '/clear')
      : sendNativeChatMessage(target.ptyId, '/clear', {
          ...backendChatDelivery(target.ptyId)
        })
  args.trackPendingSend(delivery)
  args.onCommandSent('/clear', delivery)
  emitNativeChatMessageSent({
    agent: args.agent,
    runtime: nativeChatComposerTargetIsRemote(target.ptyId) ? 'remote' : 'local'
  })
  args.onSubmitted?.()
  return true
}

/** Registers a terminal-backed Native Chat pane for the `chat.clear` built-in action. */
export function useNativeChatPtyClearTarget(
  targetConfig: NativeChatPtyClearTargetConfig | undefined,
  dispatchArgs: NativeChatPtyClearDispatchArgs
): void {
  const rootRef = targetConfig?.rootRef
  const latestRef = useRef({ isActive: targetConfig?.isActive === true, dispatchArgs })
  useLayoutEffect(() => {
    latestRef.current = { isActive: targetConfig?.isActive === true, dispatchArgs }
  })

  useLayoutEffect(() => {
    const root = rootRef?.current
    if (!root) {
      return undefined
    }
    return registerNativeChatClearTarget(root, {
      canClear: () =>
        canDispatchNativeChatPtyClear({
          ...latestRef.current.dispatchArgs,
          isActive: latestRef.current.isActive
        }),
      clear: () =>
        dispatchNativeChatPtyClear({
          ...latestRef.current.dispatchArgs,
          isActive: latestRef.current.isActive
        })
    })
  }, [rootRef])
}
