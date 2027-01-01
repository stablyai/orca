import * as z from 'zod'
import { CHAT_APP_SOURCES } from '#shared/connectors/chat-app-registry'
import { salvagingArray } from '#shared/validation/zod-salvage'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

// A newer computer's places in an app this phone doesn't know are left out, not the whole list.
const App = z.enum(CHAT_APP_SOURCES)
export const resultPlacesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.result-places',
    method: 'bots.resultPlaces',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'result-places',
      z.object({
        places: salvagingArray(
          z.object({
            ref: z.string(),
            app: App,
            name: z.string(),
            workspace: z.string().optional(),
            joins: z.literal(true).optional()
          })
        ).nullable(),
        failed: salvagingArray(App).optional(),
        more: salvagingArray(App).optional(),
        saved: z
          .union([z.object({ gone: z.literal(true) }), z.object({ name: z.string().optional() })])
          .optional()
      })
    )
  })
)
