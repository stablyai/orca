import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { AGENT_TUI_CLEAR_INPUT_MAX } from '#shared/agent-launch/startup/agent-tui-input-clear'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { getVerifiedNativeChatCommands } from '#shared/native-chat/input/commands/native-chat-agent-profiles'
import { translate } from '@/i18n/i18n'
import { emitNativeChatMessageSent } from '@/lib/agent-session/telemetry/native-chat-telemetry'
import {
  registerNativeChatClearTarget,
  type NativeChatClearTarget
} from '@/store/native-chat/mounted-composers/native-chat-clear-target'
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

export type BindNativeChatPtyClearTarget = (target: NativeChatClearTarget | null) => () => void

type NativeChatPtyClearDispatchArgs = {
  agent: AgentType
  disabled: boolean
  held: boolean
  isWorking: boolean
  isDispatchingSessionOption: boolean
  resolveTarget: () => NativeChatResolvedTarget | null
  trackPendingSend: NativeChatSendLifecycle['trackPendingSend']
  onCommandSent: (command: string, delivery: NativeChatSendHandle) => void
  onWriteRejected?: () => void
  setNotice?: (notice: string | null) => void
  onSubmitted?: () => void
}

export function supportsNativeChatPtyClear(agent: AgentType): boolean {
  return getVerifiedNativeChatCommands(agent).some((entry) => entry.name === 'clear')
}

export function canDispatchNativeChatPtyClear(
  args: Pick<
    NativeChatPtyClearDispatchArgs,
    'agent' | 'disabled' | 'held' | 'isWorking' | 'isDispatchingSessionOption' | 'resolveTarget'
  > & { isActive?: boolean }
): boolean {
  return (
    args.isActive !== false &&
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
  args: NativeChatPtyClearDispatchArgs & { isActive?: boolean }
): boolean {
  if (!canDispatchNativeChatPtyClear(args)) {
    return false
  }
  const target = args.resolveTarget()
  if (!target) {
    return false
  }
  const deliveryOptions = backendChatDelivery(target.ptyId)
  const notifyRemoteRejected = (): void => {
    args.onWriteRejected?.()
    args.setNotice?.(translate('components.native-chat.messageNotSent', 'Message not sent'))
  }
  const delivery =
    args.agent === 'codex'
      ? sendNativeChatTypedCommand(target.ptyId, '/clear', {
          ...deliveryOptions,
          clearInput: AGENT_TUI_CLEAR_INPUT_MAX
        })
      : sendNativeChatMessage(target.ptyId, '/clear', {
          ...deliveryOptions,
          // Always supply onWriteRejected so remote PTYs stay on the observed-write path.
          onWriteRejected: () => {
            if (!deliveryOptions) {
              notifyRemoteRejected()
            }
          }
        })
  if (args.agent === 'codex' && !deliveryOptions && (args.onWriteRejected || args.setNotice)) {
    void delivery.outcome?.then((outcome) => {
      if (outcome === 'not-submitted') {
        notifyRemoteRejected()
      }
    })
  }
  args.trackPendingSend(delivery)
  args.onCommandSent('/clear', delivery)
  emitNativeChatMessageSent({
    agent: args.agent,
    runtime: nativeChatComposerTargetIsRemote(target.ptyId) ? 'remote' : 'local'
  })
  args.onSubmitted?.()
  return true
}

/** Registers a terminal-backed Native Chat pane root for the `chat.clear` built-in action. */
export function useNativeChatPtyClearTarget(
  rootRef: RefObject<HTMLElement | null>,
  isActive: boolean
): BindNativeChatPtyClearTarget {
  const activeRef = useRef(isActive)
  const targetRef = useRef<NativeChatClearTarget | null>(null)
  useLayoutEffect(() => {
    activeRef.current = isActive
  })

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) {
      return undefined
    }
    return registerNativeChatClearTarget(root, {
      canClear: () => activeRef.current && targetRef.current?.canClear() === true,
      clear: () => (activeRef.current ? (targetRef.current?.clear() ?? false) : false)
    })
  }, [rootRef])

  return useCallback((target: NativeChatClearTarget | null) => {
    targetRef.current = target
    return () => {
      if (targetRef.current === target) {
        targetRef.current = null
      }
    }
  }, [])
}

/** Publishes a composer's PTY `/clear` handler to its ancestor pane root once mounted. */
export function usePublishNativeChatPtyClearTarget(
  bindTarget: BindNativeChatPtyClearTarget | undefined,
  enabled: boolean,
  dispatchArgs: NativeChatPtyClearDispatchArgs
): void {
  const latestRef = useRef(dispatchArgs)
  useLayoutEffect(() => {
    latestRef.current = dispatchArgs
  })

  useLayoutEffect(() => {
    if (!bindTarget || !enabled) {
      return undefined
    }
    return bindTarget({
      canClear: () => canDispatchNativeChatPtyClear(latestRef.current),
      clear: () => dispatchNativeChatPtyClear(latestRef.current)
    })
  }, [bindTarget, enabled])
}
