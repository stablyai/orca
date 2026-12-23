import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ContentBlock, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'

export type AcpSteeringOutcome = 'injected' | 'promptRequired' | 'failed'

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

/** Whether a dialect that starts queue-only had mid-turn steering confirmed at initialize. */
export function acpLiveSteeringConfirmed(
  dialect: AcpPromptSteeringDialect & { sessionSteering?: AcpSessionSteering },
  initialized: InitializeResponse
): boolean {
  return (
    (dialect.sessionSteering?.live === true && dialect.sessionSteering.supported(initialized)) ||
    (dialect.promptSteering?.live === true && acpPromptSteersSupported(dialect, initialized))
  )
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
