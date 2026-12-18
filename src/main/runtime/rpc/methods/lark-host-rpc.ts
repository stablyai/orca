// Shared host RPC wrapper for the local Feishu/Lark setup and review methods.
import { BOT_LARK_OFF } from '../../../../shared/connector-bot-lark-contract'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import { larkConnectorOn } from '../../../lark/lark-switch'
import {
  LarkCredentialStore,
  type LarkAppCredentialInput
} from '../../../lark/lark-credential-store'
import type { LarkHostService } from '../../../lark/lark-host-service'
import type { RpcContext } from '../core'

export const larkHostRpc = createLocalConnectorRpc<
  RpcContext,
  LarkHostService,
  LarkAppCredentialInput
>({
  offError: BOT_LARK_OFF,
  isEnabled: larkConnectorOn,
  getHost: (ctx) => ctx.runtime.larkHost,
  getLifecycle: (ctx) => ctx.runtime.larkHostLifecycle,
  overwriteCredentials: (filePath, cred) => new LarkCredentialStore(filePath).overwriteWithApp(cred)
})
