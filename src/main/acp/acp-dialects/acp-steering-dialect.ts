import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ContentBlock, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'

export type AcpSteeringOutcome = 'injected' | 'promptRequired' | 'failed'

export type AcpPromptSteering = {
  /** Starts queue-only until initialize confirms support, for CLIs whose older versions lack steering. */
  live?: true
  supported(initialized: InitializeResponse): boolean
}

export type AcpSessionSteering = {
  /** Starts queue-only until initialize confirms support, for CLIs whose older versions lack steering. */
  live?: true
  supported(initialized: InitializeResponse): boolean
  /** Undefined when the reply proves nothing. */
  steer(
    connection: Pick<AcpStructuredConnection, 'requestExtension' | 'steerSession'>,
    sessionId: string,
    send: { prompt: ContentBlock[]; clientMessageId: string }
  ): Promise<AcpSteeringOutcome | undefined>
}

const steeringSupportSchema = lazyZodSchema(() =>
  z.looseObject({ steering: z.looseObject({ supported: z.literal(true) }) })
)
const steeringReplySchema = lazyZodSchema(() =>
  z.looseObject({ outcome: z.enum(['injected', 'promptRequired', 'failed']) })
)

/** Shared ACP `_session/steering` extension gated on `initialize._meta.steering.supported`. */
export const ACP_EXTENSION_SESSION_STEERING: AcpSessionSteering = {
  supported: ({ _meta }) => steeringSupportSchema.safeParse(_meta).success,
  steer: async (connection, sessionId, { prompt }) =>
    steeringReplySchema.safeParse(
      await connection.requestExtension('_session/steering', { sessionId, prompt })
    ).data?.outcome
}
