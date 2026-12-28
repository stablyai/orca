import { notifyTerminalInputNotSent } from '@/components/terminal-pane/input/terminal-input-not-sent-notice'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'

export type NativeChatResolvedTarget = {
  ptyId: string
}

/** After Stop, use a queue card or a direct send held by the host until settlement. */
export type NativeChatAfterStopSend = 'queue' | 'send'

export function nativeChatComposerTargetIsRemote(ptyId: string | null): boolean {
  return ptyId !== null && isRemoteRuntimePtyId(ptyId)
}

export function backendChatDelivery(ptyId: string) {
  if (!window.api?.pty?.onReconnected || nativeChatComposerTargetIsRemote(ptyId)) {
    return undefined
  }
  return {
    stopOnUnconfirmed: true,
    onDeliverySettled(ok: boolean) {
      if (!ok) {
        notifyTerminalInputNotSent(ptyId)
      }
    }
  }
}
