import type { ConnectAcpAgent } from '../process/acp-structured-connection'
import type { AcpAgentConnection } from '../process/acp-agent-connection'
import type { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'

/** Native protocol adapters reuse Orca's ACP conversation lifecycle and timeline. */
export type AcpNativeProtocolOptions = {
  connect?: ConnectAcpAgent<AcpAgentConnection>
  /** Native transports cannot use the ACP daemon's replay framing. */
  nativeTransport?: true
  nativeGoals?: true
  nativeCheckpoints?: true
  adapter?: typeof AcpStructuredSessionAdapter
  /** Sibling CLI when the protocol executable has no version flag. */
  versionCommand?: (command: string) => string
}
