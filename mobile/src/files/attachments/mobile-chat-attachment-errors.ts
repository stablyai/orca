import { BridgeReplyRefusedError } from '../../mobile-web-shell/bridge/client-state/bridge-client-errors'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'

// A rejected or invalid reply must start fresh. Interrupted requests can resume the same snapshot.
export class AttachmentContentError extends Error {}

export function invalidAttachmentReply(error: unknown): boolean {
  return (
    error instanceof AttachmentContentError ||
    error instanceof BridgeReplyRefusedError ||
    error instanceof RpcIncompatibleReplyError ||
    // Errors reconstructed on the page keep the shell's name, not its class.
    (error instanceof Error && error.name === 'BridgeReplyUndeliverableError')
  )
}
