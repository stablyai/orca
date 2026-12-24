import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ContentBlock, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'

/** `turnEndRequired`: goes out as its own prompt after the running turn, which is never cancelled for it. */
export type AcpSteeringOutcome = 'injected' | 'promptRequired' | 'turnEndRequired' | 'failed'

type SteeringSupport =
  | { supported(initialized: InitializeResponse): boolean }
  /** Asks the running agent, for one whose initialize says nothing about steering. */
  | {
      live: true
      probe(connection: Pick<AcpStructuredConnection, 'probeSteerSession'>): Promise<boolean>
    }

export type AcpSessionSteering = SteeringSupport & {
  /** Starts queue-only until the running agent confirms support, for CLIs whose older versions lack it. */
  live?: true
  /** Undefined when the reply proves nothing. */
  steer(
    connection: Pick<AcpStructuredConnection, 'requestExtension' | 'steerSession'>,
    sessionId: string,
    send: { prompt: ContentBlock[]; clientMessageId: string }
  ): Promise<AcpSteeringOutcome | undefined>
}

export type AcpUnpromptedTurnDialect = {
  unpromptedTurnProbe?(
    connection: AcpStructuredConnection,
    sessionId: string
  ): () => Promise<boolean>
}

const steeringSupportSchema = lazyZodSchema(() =>
  z.looseObject({ steering: z.looseObject({ supported: z.literal(true) }) })
)
const steeringReplySchema = lazyZodSchema(() =>
  z.looseObject({ outcome: z.enum(['injected', 'promptRequired', 'failed']) })
)

/** Shared ACP `_session/steering` extension gated on `initialize._meta.steering.supported`. */
export const ACP_EXTENSION_SESSION_STEERING = {
  supported: ({ _meta }) => steeringSupportSchema.safeParse(_meta).success,
  steer: async (connection, sessionId, { prompt }) =>
    steeringReplySchema.safeParse(
      await connection.requestExtension('_session/steering', { sessionId, prompt })
    ).data?.outcome
} satisfies AcpSessionSteering
