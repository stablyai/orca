import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { AcpAgentError } from '../transport/acp-errors'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'

const idleSchema = lazyZodSchema(() => z.looseObject({ reason: z.literal('noRunningTurn') }))
const busySchema = lazyZodSchema(() => z.looseObject({ field: z.literal('prompt') }))

// Steering checks for a running turn before the prompt: an invalid one tells busy, undelivered.
export function opencodeTurnProbe(
  connection: Pick<AcpStructuredConnection, 'initialize' | 'requestExtension'>,
  sessionId: string
): () => Promise<boolean> {
  const params = { sessionId, prompt: [{ type: 'image' }] }
  // Busy counts only once this connection has answered idle, or a turn might never end.
  let trust: 'unproven' | 'proven' | 'refused' = 'unproven'
  return async () => {
    try {
      if (trust !== 'refused') {
        const supported = ACP_EXTENSION_SESSION_STEERING.supported(await connection.initialize())
        const reply =
          supported && (await connection.requestExtension('_session/steering', params, 5_000))
        trust = idleSchema.safeParse(reply).success ? 'proven' : 'refused'
      }
    } catch (error) {
      const refusal = error instanceof AcpAgentError && error.code === -32602 ? error.data : null
      if (busySchema.safeParse(refusal).success) {
        return trust === 'proven'
      }
      trust = 'refused'
    }
    return false
  }
}
