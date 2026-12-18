import type { ContentBlock, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'

export type AcpSteeringOutcome = 'injected' | 'promptRequired' | 'failed'

export type AcpSessionSteering = {
  supported(initialized: InitializeResponse): boolean
  /** Undefined when the reply proves nothing. */
  steer(
    connection: Pick<AcpStructuredConnection, 'requestExtension' | 'steerSession'>,
    sessionId: string,
    send: { prompt: ContentBlock[]; clientMessageId: string }
  ): Promise<AcpSteeringOutcome | undefined>
}
