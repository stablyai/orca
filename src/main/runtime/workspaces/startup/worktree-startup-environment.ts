import type { Repo } from '../../../../shared/repository/repo-types'
import type { resolveStartupAgentLaunchRuntime } from '../../terminal/launch/agent-launch-scope-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'

export type WorktreeStartupEnvironment = {
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
  settings: ReturnType<RuntimeStore['getSettings']>
  /** Resolve the execution host's quoting/spawn fact, or the repair error that refuses startup. */
  getLaunchRuntime: (agent: TuiAgent) => ReturnType<typeof resolveStartupAgentLaunchRuntime>
  /** Replaces the configured arguments for this launch; `null` means none. */
  agentArgs?: string | null
  /** An automation's saved extras, merged over the launch's arguments. */
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  extraAgentArgs?: string
  /** Orca, not a user, types into this agent once it starts. */
  suppressStartupUpdatePrompt?: boolean
  /** Caller-supplied telemetry attribution, validated leniently at the host boundary. */
  launchSource?: string
}
