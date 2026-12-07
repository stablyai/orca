import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { knowledgeAccessStampSchema } from '../../shared/knowledge/knowledge-access'
import { z } from 'zod'
import {
  knowledgeAttachFileSchema,
  type KnowledgeAttachFile
} from '../../shared/knowledge/knowledge-attachment'
import type { RpcContext } from '../runtime/rpc/core'
import { captureKnowledgeSourceWorkspace } from './knowledge-source-file-authority'
import { callKnowledgeSession } from './knowledge-session-call'
import { readKnowledgeSourceInWorker } from './knowledge-source-file-client'
import { knowledgeDigest } from './knowledge-record-codec'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

const lanes = new Map<string, Promise<void>>()
const statusSchema = lazyZodSchema(() =>
  z.object({
    access: knowledgeAccessStampSchema,
    writesEnabled: z.boolean(),
    memoryFlush: z.boolean()
  })
)

export async function attachKnowledgeWorkspaceFile(
  value: KnowledgeAttachFile,
  context: RpcContext
): Promise<unknown> {
  const input = knowledgeAttachFileSchema.parse(value)
  const source = await captureKnowledgeSourceWorkspace(context)
  return runKeyedSerializedOperation(lanes, source.identity, async () => {
    const initial = statusSchema.parse(
      await callKnowledgeSession(context, { operation: 'fileAuthorization' })
    )
    const check = async () => {
      await source.revalidate()
      const status = statusSchema.parse(
        await callKnowledgeSession(context, { operation: 'fileAuthorization' })
      )
      if (
        status.memoryFlush ||
        !status.writesEnabled ||
        status.access.vaultId !== input.expectedVaultId ||
        JSON.stringify(status.access) !== JSON.stringify(initial.access)
      ) {
        throw new Error('Knowledge file attachment is read-only or its configured vault changed')
      }
    }
    await check()
    const sourceIdentity = knowledgeDigest(
      JSON.stringify([source.identity, input.path, input.sha256])
    )
    let filename: string | undefined
    let offset = 0
    let size: number | undefined
    await readKnowledgeSourceInWorker(
      { root: source.root, base: source.base, path: input.path, sha256: input.sha256 },
      source.revalidate,
      async (frame) => {
        if (frame.type === 'ready') {
          filename = frame.filename
          size = frame.size
          await check()
          return
        }
        if (!filename || frame.offset !== offset) {
          throw new Error('Knowledge source stream offset changed')
        }
        await callKnowledgeSession(context, {
          operation: 'attachPinned',
          access: initial.access,
          input: {
            requestId: input.requestId,
            expectedVaultId: input.expectedVaultId,
            filename,
            attribution: input.attribution,
            mediaType: input.mediaType,
            expectedSha256: input.sha256,
            sourceIdentity,
            offset,
            bytesBase64: frame.bytesBase64,
            final: false
          }
        })
        offset += Buffer.byteLength(frame.bytesBase64, 'base64')
      },
      context.signal,
      source.watchRevocation
    )
    if (!filename || size !== offset) {
      throw new Error('Knowledge source stream did not complete')
    }
    await check()
    return callKnowledgeSession(context, {
      operation: 'attachPinned',
      access: initial.access,
      input: {
        requestId: input.requestId,
        expectedVaultId: input.expectedVaultId,
        filename,
        attribution: input.attribution,
        mediaType: input.mediaType,
        expectedSha256: input.sha256,
        sourceIdentity,
        offset,
        bytesBase64: '',
        final: true
      }
    })
  })
}
