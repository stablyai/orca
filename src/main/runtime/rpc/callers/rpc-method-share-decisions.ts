import { SHARE_BY_BOT } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import type { RpcMethodPermission } from './rpc-method-permission'

/** Both decisions at once for a method a share may not call: its caller permission, and no share. */
export function notShared<P extends RpcMethodPermission>(permission: P) {
  return { permission, share: 'not-shared' } as const
}

/** Both decisions for a method a teammate may call on the shared agent alone: the bot it names must be it. */
export function sharedByBot<P extends RpcMethodPermission>(permission: P) {
  return { permission, share: SHARE_BY_BOT } as const
}
