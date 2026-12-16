import type { McpServer } from '../generated/acp-protocol.generated'
import type { StructuredAgentCommand } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'
import type { SavedProviderTurnReads } from '../../native-chat/agent-session-journal/journal-provider-turn-saved'
import type { ReadOnlySessionMode } from '../../bots/bot-look-around-policy'
import type { AcpVisualsLaunchFields } from './acp-visuals-instructions'
import type * as contract from './acp-launch-contract'
import type * as skillRoots from './acp-structured-launch-skill-roots'

export type AcpStructuredLaunch = StructuredAgentCommand &
  AcpVisualsLaunchFields &
  contract.AcpSessionStoreLaunchFields & {
    spec: contract.AcpLaunchSpec
    antigravityChatAuth?: AntigravityChatAuthConfig
    args: string[]
    cwd: string
    /** Sealed for spawns; recovery reads use the unsealed agent environment. */
    env: Record<string, string>
    envToDelete: string[]
    fullAccess: boolean
    /** False for read-only/tool-free launches that must not inherit host user overrides. */
    allowUserOverrides?: boolean
    /** How this launch is held to reads, for permission answers and transcript guards. */
    readOnly?: ReadOnlySessionMode | null
    /** A tool-free run (`StructuredAgentLaunchBasis.toolFree`) and the empty folder it starts in. */
    toolFree?: { cwd: string }
    /** The bot's own tools and `spec.ownMcpServers`, opened with each session; absent: none. */
    mcpServers?: McpServer[]
    /** Names of Orca-delivered servers in `mcpServers` (excluding `spec.ownMcpServers`). */
    orcaMcpServerNames?: readonly string[]
    /** Whether this launch runs in a bot home (tracks Antigravity MCP scope even when empty). */
    botScopedMcp?: true
    /** True only when the non-bot host MCP config file and `.orca` directory are absent (`ENOENT`). */
    hostMcpConfigAbsent?: true
    /** Carries grants that end with this app (a bot's tool-relay token), so it can't outlive it. */
    appBoundGrants?: true
    /** `mcpServerSetKey` of the servers Orca delivered, not the agent's own (its config's). */
    toolsKey?: string
    /** The saved model the launch line carries. */
    launchModel?: string
    /** The chat's saved model and effort picks, carried for replacement restoration. */
    intendedOptions?: { model?: string; effort?: string }
    /** See `AcpLaunchInvocation.kept`; `only` also when the login couldn't be prepared for it. */
    kept?: contract.AcpKeptLaunch
    /** Set by the account's preparation (`prepareAcpLaunch`). */
    preparedAccount?: contract.AcpPreparedAccount
    /** The launched program's version, when its check or managed release names it. */
    version?: string
    /** The home this launch runs on (moved home before first turn, else the record's home). */
    accountHome?: AgentSessionAccountHome
    /** The home this launch moved the chat to, which the chat keeps from now on. */
    launchedAccountHome?: AgentSessionAccountHome
    resume: {
      sessionId: string
      key: string
      cursor?: string
      /** True when the head provider handle was adopted from external history (`origin === 'adopted'`). */
      adopted?: true
      /** True when the chat journal durably recorded this provider session as poisoned. */
      poisoned?: boolean
      /** A chat-created session with no exchanged turn may never have been saved. */
      mayBeUnsaved: () => Promise<boolean>
      /** The writer decides which lost conversations still need warning rows. */
      lossKeys: readonly { key: string; reason: string }[]
    } | null
  }

export type AcpStructuredLaunchPartDeps = {
  savedSession: SavedProviderTurnReads
  resolveCommand?: typeof resolveCliCommand
  resolveLaunchArgs?: () => Promise<string[]> | string[]
  homePath?: string
  inheritedEnv?: NodeJS.ProcessEnv
  probeVersion?: AgentCliVersionReader
  dataDirectory: string
} & Pick<skillRoots.AcpLaunchVisualsDeps, 'logger'>
