import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
// What a tool process several chats share gives one session's tools in place of a chat's own seal.
import {
  CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  SHARED_TOOL_PROCESS_CLI_ENV,
  SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD
} from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'

/** Every name `sharedToolProcessSessionEnv` writes to a session's published tool env file. */
export const SHARED_TOOL_PROCESS_SESSION_ENV_NAMES: readonly string[] = [
  ...SHARED_TOOL_PROCESS_CLI_ENV,
  ...CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
]

/** Hands a session's tool environment to the shared process, by the provider's own session id;
 *  resolves to its withdrawal. */
export type PublishSharedToolProcessSessionEnv = (input: {
  /** The launch's sealed environment (the agent's home, for one). */
  env: Readonly<Record<string, string>>
  accountHome?: AgentSessionAccountHome
  providerSessionId: string
  /** `null` unsets a name the shared process inherited. */
  values: Readonly<Record<string, string | null>>
  /** False once the child ended: a write still waiting must not land. */
  live: () => boolean
  /** A bot's session, whose limits its tools must carry: rejects unless they will reach them. */
  mustReach: boolean
  /** The launched program's version, when known. */
  agentVersion?: string
}) => Promise<() => Promise<void>>

/** What keeps a new session launched with `env` from giving its tools their own environment, said
 *  as a reason; null when nothing does. */
export type SharedToolProcessSessionEnvGap = (input: {
  env: Readonly<Record<string, string>>
  accountHome?: AgentSessionAccountHome
  /** The installed program's version, when known. */
  agentVersion?: string
}) => Promise<string | null>

export type SharedToolProcessConfig = {
  publishSessionEnv: PublishSharedToolProcessSessionEnv
  /** Read before a chat that must run Orca commands as itself starts. */
  sessionEnvGap: SharedToolProcessSessionEnvGap
  /** Publishes per-chat inline visuals env and prompt instructions through the shared tool process. */
  deliverVisuals?: true
}

/** A sealed child's caller identity, and the environment a shared process gives that session's
 *  tools instead: this app's CLI, the token Orca trades for the identity, and the identity unset. */
export function sharedToolProcessSessionEnv(
  sealed: Readonly<Record<string, string>>,
  token: string,
  visualsPrompt?: string
): { caller: Record<string, string>; tools: Record<string, string | null> } {
  const caller = Object.fromEntries(
    CALLER_IDENTITY_ENV.flatMap((key) => (sealed[key] === undefined ? [] : [[key, sealed[key]]]))
  )
  return {
    caller,
    tools: {
      ...Object.fromEntries(SHARED_TOOL_PROCESS_CLI_ENV.map((key) => [key, sealed[key] ?? null])),
      ...Object.fromEntries(CALLER_IDENTITY_ENV.map((key) => [key, null])),
      [ORCA_AGENT_SESSION_TOOL_TOKEN_ENV]: token,
      [NATIVE_CHAT_SCRATCH_DIR_ENV]: sealed[NATIVE_CHAT_SCRATCH_DIR_ENV] ?? null,
      ...(visualsPrompt ? { [SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD]: visualsPrompt } : {})
    }
  }
}
