import { z } from 'zod'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { AcpAgentError } from '../transport/acp-errors'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'

const PROBE_TIMEOUT_MS = 5_000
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
  const ask = async (): Promise<'proven' | 'refused' | 'busy'> => {
    try {
      const supported = ACP_EXTENSION_SESSION_STEERING.supported(await connection.initialize())
      if (!supported || trust === 'refused') {
        return 'refused'
      }
      const reply = await connection.requestExtension(
        '_session/steering',
        params,
        PROBE_TIMEOUT_MS,
        'cancel'
      )
      return idleSchema.safeParse(reply).success ? 'proven' : 'refused'
    } catch (error) {
      const refusal = error instanceof AcpAgentError && error.code === -32602 ? error.data : null
      return busySchema.safeParse(refusal).success ? 'busy' : 'refused'
    }
  }
  return async () => {
    if (trust === 'refused') {
      return false
    }
    const answer = await withTimeout(ask(), PROBE_TIMEOUT_MS, 'refused')
    if (answer === 'busy') {
      return trust === 'proven'
    }
    trust = answer
    return false
  }
}
