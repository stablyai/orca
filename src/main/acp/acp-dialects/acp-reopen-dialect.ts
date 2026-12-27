import type { AcpAgentError } from '../transport/acp-errors'

/** How an agent answers when a saved session is reopened. */
export type AcpReopenDialect = {
  /** The agent refused to reopen this session from `cwd` because it keeps it in another folder. */
  sessionInOtherFolder?(error: AcpAgentError, sessionId: string, cwd: string): boolean
  /** Reopen refusal (such as an already-active session) that must fail instead of starting a replacement chat. */
  reopenRefusedKeepSession?(error: AcpAgentError): boolean
  /** The agent has no such session, said with another code than ACP's resource-not-found. */
  reopenFoundNoSession?(error: AcpAgentError): boolean
  /** Reopening moves a session into the folder it is reopened from, so reopen it where it is listed. */
  reopenMovesSession?: true
  /** Loading an external session must not raise its permission level. */
  keepStricterAdoptedMode?: true
}
