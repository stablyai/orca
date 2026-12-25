import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { CodexHomeContext } from '../../../../shared/bots/bot-codex-home-context'
// What a bot's Codex chat adds to a structured launch.
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { CodexLaunchAccountBinding } from '../../app-server/codex-app-server-connection-types'

export type CodexHomeState = Pick<
  CodexBotLaunchOptions,
  'readOnly' | 'ephemeral' | 'readHomeContext'
> & {
  requestedHomeContext?: CodexHomeContext
  codexHomeAttempt?: AgentSessionProviderHandleLink['codexHomeAttempt']
  homeLaunchModel?: string
  homeTransitionModel?: string
  homeContextModel?: string
  homeContextStale?: boolean
}

export type CodexBotLaunchOptions = {
  previousHomeContext?: AgentSessionProviderHandleLink['codexHomeAttempt']
  homeContext?: CodexHomeContext
  readHomeContext?: () => CodexHomeContext | undefined
  /** Given to a new thread only: a resumed one keeps those it started with. */
  developerInstructions?: string
  /** A bot's look-around or tidy-up: the host answers its approvals by this mode. */
  readOnly?: ReadOnlySessionMode
  /** Keep the thread out of Codex's persisted history and conversation list (a bot's look-around or tidy-up). */
  ephemeral?: true
  /** Read-only sessions' config: MCP servers, plugins and web search off. */
  threadConfig?: Record<string, unknown>
  /** The bot's linked-skills folder, an extra root Codex rereads as Orca updates it;
   *  developerInstructions says how to use its skills. */
  linkedSkillsRoot?: string
  /** Codex turned the roots down, so the bot's turns list the skills, with paths, instead. */
  linkedSkillsRefused?: () => void
  /** Verified launch account binding for this Codex spawn. */
  launchAccount?: CodexLaunchAccountBinding
}
