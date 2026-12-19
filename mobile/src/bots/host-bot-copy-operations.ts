import * as z from 'zod'
import type { HostBotCopyHost } from '../../../src/shared/bots/host-bot-copy'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

// The paired coordinator's copies of its fleet hosts' bots; only the outer shape is read here.
const HostsShape = z.object({
  hosts: z.array(
    z.looseObject({
      environmentId: z.string(),
      hostName: z.string(),
      gone: z.boolean(),
      bots: z.array(
        z.looseObject({
          botId: z.string(),
          definition: z.looseObject({ name: z.string(), automations: z.array(z.unknown()) }),
          runs: z.array(z.unknown())
        })
      )
    })
  )
})

export const hostBotCopiesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.host-copies-list',
    method: 'bots.hostCopies.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('host-bot-copies', HostsShape)
  })
)

/** The checked reply as the shared contract types it. */
export function readHostBotCopies(value: z.infer<typeof HostsShape>): HostBotCopyHost[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the coordinator's bots.hostCopies.list answer, its lists checked above.
  return value.hosts as unknown as HostBotCopyHost[]
}

export const hostBotCopyRevive = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.host-copy-revive',
    method: 'bots.hostCopies.revive',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'host-bot-copy-revived',
      z.looseObject({ bot: z.looseObject({ name: z.string() }) })
    )
  })
)

export const hostBotCopyDelete = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.host-copy-delete',
    method: 'bots.hostCopies.delete',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('host-bot-copy-deleted', z.unknown())
  })
)
