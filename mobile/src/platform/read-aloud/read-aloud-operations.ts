import * as z from 'zod'
import { defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

// The fields the page reads; the rest of the status is for Settings and the CLI.
const voiceStatusSchema = z.looseObject({
  configured: z.boolean(),
  unreadable: z.string().nullable()
})

const voiceClipSchema = z.looseObject({
  mimeType: z.literal('audio/mpeg'),
  audioBase64: z.string()
})

// Coded refusals ("method_not_found: …") let the page tell a stock host from a failing one.
export const readAloudServerStatusRead = defineRpcOperation({
  name: 'speech.read-aloud-server-status',
  method: 'speech.readAloudServer.status',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('read-aloud-server-status', voiceStatusSchema)
})

export const readAloudSynthesize = defineRpcOperation({
  name: 'speech.read-aloud-synthesize',
  method: 'speech.readAloud.synthesize',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('read-aloud-clip', voiceClipSchema)
})
