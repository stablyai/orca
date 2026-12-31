import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { createBackendDesktopCoreCalls } from './backend-core-calls'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

const localFile = lazyZodSchema(() =>
  z.object({
    filePath: z.string().min(1),
    access: z.object({ kind: z.literal('user-file') }).optional(),
    expectedExecutionHostId: z.literal('local'),
    connectionId: z.undefined().optional(),
    expectedSshTargetId: z.undefined().optional(),
    expectedSshConnectionGeneration: z.undefined().optional()
  })
)
const textSave = lazyZodSchema(() =>
  localFile.extend({ content: z.string(), recoverLostReply: z.literal(true) })
)
const byteSave = lazyZodSchema(() => localFile.extend({ bytes: z.instanceof(Uint8Array) }))

// A lost reply can follow a completed write. Verify only the bytes sent, never replay the save.
export async function confirmInterruptedEditorSave(
  backend: BackendRuntimeControlClient,
  channel: 'fs:writeFile' | 'fs:writeFileBytes',
  request: unknown,
  signal: AbortSignal
): Promise<boolean> {
  const parsed = (channel === 'fs:writeFile' ? textSave : byteSave).safeParse(request)
  if (!parsed.success) {
    return false
  }
  const file = parsed.data
  const bytes = 'content' in file ? file.content : file.bytes
  return createBackendDesktopCoreCalls(backend)
    .verifyLocalEditorSave(
      {
        path: file.filePath,
        userFile: file.access !== undefined,
        sha256: createHash('sha256').update(bytes).digest('hex')
      },
      signal
    )
    .catch(() => false)
}
