import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'

export type StructuredLaunchRequest = {
  identity: AgentSessionJournalIdentity
  /** The reservation's token, which the seal hands the child. */
  spawnToken: string
  permissionMode?: AgentChatPermissionChoice
}

type ComposedLaunchFields = {
  cwd: string
  env: Record<string, string>
  accessAccountId?: string | null
  enforceAccountAccess?: boolean
  retainedAccessAccountId?: string | null
  envToDelete: string[]
  /** Absent from reads, which seal no child. */
  commandEnv?: Record<string, string>
}

export type StructuredAgentLaunchPart<L> = {
  launch: Omit<L, keyof ComposedLaunchFields>
  /** The agent's environment, before the seal names the child. */
  env: Record<string, string>
  /** Agent-specific inherited keys to strip; composition adds the shared pane-identity keys. */
  inheritedEnvToDelete: readonly string[]
  /** See `sealStructuredSessionChild`. */
  cliRuntimeCommand?: string
  /** Added to the commands' environment (`SealedStructuredSessionChild.commandEnv`); the seal's identity wins. */
  commandEnv?: Readonly<Record<string, string>>
}

export type ComposedStructuredLaunch<L> = Omit<L, keyof ComposedLaunchFields> & ComposedLaunchFields

/** The child to spawn, sealed with the reservation's token. */
export type StructuredAgentLaunchResolver<L> = (
  request: StructuredLaunchRequest
) => Promise<ComposedStructuredLaunch<L>>

/** The same launch for a read that starts no child: the agent's own env, unsealed. */
export type StructuredAgentLaunchReader<L> = (
  identity: AgentSessionJournalIdentity
) => Promise<ComposedStructuredLaunch<L>>
