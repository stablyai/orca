// What every `bots.lark.*` method shares: the Feishu/Lark host to run on and its result shapes.
import {
  BOT_LARK_OFF,
  type ConnectorLarkResult
} from '../../../../shared/connector-bot-lark-contract'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import {
  LarkCredentialStore,
  type LarkAppCredentialInput
} from '../../../lark/lark-credential-store'
import type { LarkHostService } from '../../../lark/lark-host-service'
import { larkConnectorOn } from '../../../lark/lark-switch'
import type { RpcContext } from '../core'

export const ok = <T>(value: T): ConnectorLarkResult<T> => ({ ok: true, value })
export const fail = <T>(error: string): ConnectorLarkResult<T> => ({ ok: false, error })

export const larkRpc = createLocalConnectorRpc<RpcContext, LarkHostService, LarkAppCredentialInput>(
  {
    offError: BOT_LARK_OFF,
    isEnabled: larkConnectorOn,
    getHost: (ctx) => ctx.runtime.larkHost,
    getLifecycle: (ctx) => ctx.runtime.larkHostLifecycle,
    overwriteCredentials: (filePath, cred) =>
      new LarkCredentialStore(filePath).overwriteWithApp(cred)
  }
)
