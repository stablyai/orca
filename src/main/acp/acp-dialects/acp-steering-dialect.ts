import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { AcpAgentError } from '../transport/acp-errors'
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
  /** The agent takes an injected slash command as plain text; only a prompt runs it. */
  injectsCommandsAsText?: true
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
export const ACP_EXTENSION_SESSION_STEERING = {
  supported: ({ _meta }) => steeringSupportSchema.safeParse(_meta).success,
  steer: async (connection, sessionId, { prompt }) =>
    steeringReplySchema.safeParse(
      await connection.requestExtension('_session/steering', { sessionId, prompt })
    ).data?.outcome
} satisfies AcpSessionSteering

/** Hold a refused follow-up for the next turn. A missing reply cannot prove refusal. */
export const ACP_STEERING_WAIT_ON_REFUSAL = {
  ...ACP_EXTENSION_SESSION_STEERING,
  live: true,
  steer: async (...steer) => {
    try {
      const outcome = await ACP_EXTENSION_SESSION_STEERING.steer(...steer)
      // A refusal leaves the original prompt running. Cancelling it could also stop its subagents.
      return outcome === 'promptRequired' || outcome === 'failed' ? 'turnEndRequired' : outcome
    } catch (error) {
      if (error instanceof AcpAgentError) {
        return 'turnEndRequired'
      }
      throw error
    }
  }
} satisfies AcpSessionSteering
