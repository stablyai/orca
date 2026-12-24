// What a host learned the last time it started a custom ACP agent to check it or sign it in.

import type { CustomAcpAgentId } from './custom-acp-agent'

export type CustomAcpAuthMethod = {
  id: string
  name: string
  description?: string
  /** Signs in by running the agent's command with these arguments in a terminal, not over ACP. */
  terminal?: {
    command: string
    args: string[]
    env: Record<string, string>
    /** The whole sign-in, quoted for the host's terminal; absent from older hosts. */
    commandLine?: string
    /** The shell `commandLine` is quoted for; absent from older hosts. */
    shell?: 'powershell' | 'posix'
  }
}

export type CustomAcpAgentHealth = {
  agent: CustomAcpAgentId
  checkedAt: number
  /** The command started. */
  spawned: boolean
  /** It answered ACP `initialize`. */
  initialized: boolean
  agentInfo?: { name: string; version?: string }
  authMethods: CustomAcpAuthMethod[]
  /** `signed-in`: it opened a session. `needs-sign-in`: it refused one until signed in. */
  auth: 'signed-in' | 'needs-sign-in' | 'unknown'
  error?: string
}
