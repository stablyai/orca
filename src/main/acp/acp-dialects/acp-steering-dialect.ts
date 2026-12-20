import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ContentBlock, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'

/** `turnEndRequired`: goes out as its own prompt after the running turn, which is never cancelled for it. */
export type AcpSteeringOutcome = 'injected' | 'promptRequired' | 'turnEndRequired' | 'failed'

/** Gates `promptSteers` on what a build advertised at initialize. */
export type AcpPromptSteering = {
  /** Starts queue-only until initialize confirms support, for CLIs whose older versions lack steering. */
  live?: true
  supported(initialized: InitializeResponse): boolean
}

type AcpPromptSteeringDialect = {
  promptSteers?: true
  promptSteering?: AcpPromptSteering
  steerReadEndsPrompt?: true
}

export function acpPromptSteersSupported(
  dialect: AcpPromptSteeringDialect,
  initialized: InitializeResponse
): boolean {
  return dialect.promptSteers === true && (dialect.promptSteering?.supported(initialized) ?? true)
}

/** The dialect a started session runs: a build that does not confirm prompt steering queues. */
export function acpInitializedDialect<D extends AcpPromptSteeringDialect>(
  dialect: D,
  initialized: InitializeResponse
): D {
  return !dialect.promptSteers || acpPromptSteersSupported(dialect, initialized)
    ? dialect
    : { ...dialect, promptSteers: undefined, steerReadEndsPrompt: undefined }
}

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

/** Whether a build that starts queue-only confirmed prompt steering at initialize. */
export function acpLivePromptSteeringConfirmed(
  dialect: AcpPromptSteeringDialect,
  initialized: InitializeResponse
): boolean {
  return dialect.promptSteering?.live === true && acpPromptSteersSupported(dialect, initialized)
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
