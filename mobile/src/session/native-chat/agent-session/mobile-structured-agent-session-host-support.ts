import type { MobileSessionTab } from '../../tabs/mobile-session-tabs'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../../../src/shared/mcp-servers/mcp-servers'
import {
  AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY,
  AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY,
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY,
  AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import {
  AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_REORDER_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY,
  AGENT_SESSION_MCP_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_ACCOUNT_USAGE_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_CANCEL_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_SKIP_ASYNC_QUESTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_SKILLS_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
  AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
  AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { isRemoteServerOlderThanClientVersion } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-version-skew'
import {
  AGENT_SESSION_PHONE_ATTENTION_ACK_RUNTIME_CAPABILITY,
  AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/view/agent-session-attention-capabilities'
import {
  AGENT_SESSION_SEND_SELECTION_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_USAGE_LIMIT_CONTINUATION_RUNTIME_CAPABILITY,
  AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY,
  AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/options/permissions/agent-session-permission-modes-capability'
import {
  SKILL_DISCOVER_COMPACT_CAPABILITY,
  SKILL_DISCOVER_WORKSPACE_CAPABILITY
} from '../../../../../src/shared/skills/capabilities/skill-install-capability'
import { AGENT_SESSION_PHONE_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/lifecycle/stopping/agent-session-continue-interrupted-capability'
import { KEPT_CLAUDE_CREATE } from '../../../../../src/shared/terminal/pty/lifecycle/pane-attach-only-view'
import { PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/protocol/account-runtime-capabilities'

export type StructuredAgentSessionHostSupport = {
  /** A shared agent's host takes every send with no fence, as the desktop sends them, so a chat
   *  opened while the host is away needs no read first (the phone holds the send). Hosts admit sends
   *  without checking the fence (`admitAgentSessionMutation`); only hosts older than sharing did. */
  sendsWithoutFence?: boolean
  commandsOnRequest?: boolean
  coherentModelCatalog?: boolean
  modelEffortDiscovery?: boolean
  promptCancel: boolean
  questionAnswers: boolean
  // Older hosts send mid-turn messages immediately instead of queueing drafts.
  queuedMessages: boolean
  queueBatch?: boolean
  /** Send all may join the running turn; older hosts refuse it until the agent finishes. */
  queueBatchLive?: boolean
  // Older hosts refuse /compact while working instead of queueing it.
  queuedCommands: boolean
  /** Absent on older hosts: queued Edit uses the legacy composer copy there. */
  queuedMessageEdit?: boolean
  queuedMessageReorder?: boolean
  // Older hosts edit queued text only.
  queuedMessageImageEdit?: boolean
  queuedMessageSkillsEdit?: boolean
  // Hosts predating mobile access refuse this feed even if they implement it.
  statusFeed: boolean
  /** The host takes a phone's read of a chat and withdraws the alerts it covers everywhere. */
  phoneAttentionAck?: boolean
  quietRepeatedStop: boolean
  /** A send may carry the model and effort its turn runs on. */
  sendSelection?: boolean
  sendOptions: boolean
  /** Older hosts refuse a send body carrying picked skill paths. */
  sendSkills?: boolean
  /** Older hosts need the workspace folder to scan skills, which the phone does not know. */
  discoverWorkspaceSkills?: boolean
  /** The host filters skills by agent and supports compact snapshot revalidation. */
  discoverCompactSkills?: boolean
  /** A Stop naming no turn stops what the chat has in flight; an older host needs the turn. */
  conversationStop: boolean
  /** The host applies each chat's permission mode; 1.4.225–1.4.226 do without advertising it. */
  permissionModes: boolean
  permissionOwn?: boolean
  itemDetail: boolean
  /** The host says whether it recorded a send; older hosts answer only through loaded pages. */
  sendRecorded?: boolean
  phoneAttachments: boolean
  /** Older hosts lack Continue on an Orca-stopped turn or refuse it from a phone; the phone sends an ordinary message there. */
  continueInterrupted?: boolean
  /** Older hosts report goals but refuse the phone's goal changes. */
  phoneThreadGoal?: boolean
  /** The host answers `agentSession.mcp` for the `/mcp` tray. */
  mcp?: boolean
  /** The host answers a phone's `agentSession.accountUsage` for `/usage`. */
  phoneAccountUsage?: boolean
  /** Older hosts advertise rewind but refuse it from a phone. */
  phoneRewind?: boolean
  /** The host snapshots workspace files per turn and accepts `restoreFiles` on rewind. */
  rewindFiles?: boolean
  /** The host continues a usage-limited chat at its reset and publishes that on the status feed. */
  usageLimitAutoContinue: boolean
  /** The host takes "Don't continue" from a phone. */
  usageLimitContinueCancel: boolean
  /** The host takes re-enabling a cancelled automatic continue from a phone. */
  usageLimitContinueResume: boolean
  /** A send may name the usage-limit cut it continues. */
  sendUsageLimitContinuation: boolean
  /** The host saves Skip on an async question card for every device. */
  skipAsyncQuestions?: boolean
  /** The host keeps its own MCP server list, which its chats' `/mcp` tray links to. */
  mcpServers?: boolean
  /** The host takes a phone's switch between its saved Antigravity accounts. */
  phoneProviderAccountSwitch?: boolean
  /** agentSession.subscribe installs the structured host itself; skip legacy hold/release RTT. */
  subscribeInstallsHost?: boolean
  switchProvider?: boolean
  stagedTargetSelection?: boolean
  pickedAgentCommands?: boolean
  /** The host can keep a Claude chat on its own account, and answers what became of it. */
  keepsAccounts?: boolean
  /** The host answers `agentSession.agents` with its registered agents and their capabilities. */
  registeredAgents?: boolean
}

export type MobileHarnessSwitchUnavailableReason =
  | 'host-unreachable'
  | 'host-outdated'
  | 'host-unsupported'

export const mobileHarnessSwitchUnavailableReason = (args: {
  connected: boolean
  enabled: boolean
  hostSupport: StructuredAgentSessionHostSupport | null
  hostAppVersion?: string | null
  clientAppVersion?: string | null
}): MobileHarnessSwitchUnavailableReason | null =>
  !isAgentSessionProviderSwitchReleased() || !args.enabled
    ? null
    : !args.connected || args.hostSupport === null
      ? 'host-unreachable'
      : args.hostSupport.switchProvider === true
        ? null
        : isRemoteServerOlderThanClientVersion(args.hostAppVersion, args.clientAppVersion)
          ? 'host-outdated'
          : 'host-unsupported'

export const queuedMessageControlHostFlags = (hs: StructuredAgentSessionHostSupport | null) => ({
  batchCapable: hs?.queueBatch === true,
  batchLiveCapable: hs?.queueBatchLive === true,
  imagesCapable: hs?.queuedMessageImageEdit === true,
  skillsCapable: hs?.queuedMessageSkillsEdit === true,
  reorderCapable: hs?.queuedMessageReorder === true,
  editCapable: hs ? hs.queuedMessageEdit === true : null
})

export function structuredAgentSessionHostSupport(
  capabilities: readonly string[]
): StructuredAgentSessionHostSupport {
  const switchProvider =
    isAgentSessionProviderSwitchReleased() &&
    capabilities.includes(AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY)
  return {
    commandsOnRequest: capabilities.includes(AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY),
    coherentModelCatalog: capabilities.includes(AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY),
    modelEffortDiscovery: capabilities.includes(AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY),
    promptCancel: capabilities.includes(AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY),
    questionAnswers: capabilities.includes(AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY),
    queuedMessages: capabilities.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY),
    queueBatch: capabilities.includes(AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY),
    queueBatchLive: capabilities.includes(AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY),
    queuedCommands: capabilities.includes(AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY),
    queuedMessageEdit: capabilities.includes(AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY),
    queuedMessageSkillsEdit: capabilities.includes(
      AGENT_SESSION_QUEUED_MESSAGE_SKILLS_EDIT_RUNTIME_CAPABILITY
    ),
    queuedMessageReorder: capabilities.includes(
      AGENT_SESSION_QUEUED_MESSAGE_REORDER_RUNTIME_CAPABILITY
    ),
    queuedMessageImageEdit: capabilities.includes(
      AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY
    ),
    statusFeed: capabilities.includes(AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY),
    phoneAttentionAck: capabilities.includes(AGENT_SESSION_PHONE_ATTENTION_ACK_RUNTIME_CAPABILITY),
    quietRepeatedStop: capabilities.includes(AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY),
    sendSelection: capabilities.includes(AGENT_SESSION_SEND_SELECTION_RUNTIME_CAPABILITY),
    sendOptions: capabilities.includes(AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY),
    sendSkills: capabilities.includes(AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY),
    discoverWorkspaceSkills: capabilities.includes(SKILL_DISCOVER_WORKSPACE_CAPABILITY),
    discoverCompactSkills: capabilities.includes(SKILL_DISCOVER_COMPACT_CAPABILITY),
    conversationStop: capabilities.includes(AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY),
    permissionOwn: capabilities.includes(AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY),
    permissionModes: capabilities.includes(AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY),
    itemDetail: capabilities.includes(AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY),
    sendRecorded: capabilities.includes(AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY),
    phoneAttachments: capabilities.includes(AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY),
    continueInterrupted: capabilities.includes(
      AGENT_SESSION_PHONE_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY
    ),
    phoneThreadGoal: capabilities.includes(AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY),
    mcp: capabilities.includes(AGENT_SESSION_MCP_RUNTIME_CAPABILITY),
    phoneAccountUsage: capabilities.includes(AGENT_SESSION_PHONE_ACCOUNT_USAGE_RUNTIME_CAPABILITY),
    phoneRewind: capabilities.includes(AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY),
    rewindFiles: capabilities.includes(AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY),
    usageLimitAutoContinue: capabilities.includes(
      AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY
    ),
    usageLimitContinueCancel: capabilities.includes(
      AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_CANCEL_RUNTIME_CAPABILITY
    ),
    usageLimitContinueResume: capabilities.includes(
      AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_RESUME_RUNTIME_CAPABILITY
    ),
    sendUsageLimitContinuation: capabilities.includes(
      AGENT_SESSION_SEND_USAGE_LIMIT_CONTINUATION_RUNTIME_CAPABILITY
    ),
    skipAsyncQuestions: capabilities.includes(
      AGENT_SESSION_SKIP_ASYNC_QUESTIONS_RUNTIME_CAPABILITY
    ),
    mcpServers: capabilities.includes(MCP_SERVERS_RUNTIME_CAPABILITY),
    phoneProviderAccountSwitch: capabilities.includes(
      PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY
    ),
    subscribeInstallsHost: capabilities.includes(
      AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY
    ),
    keepsAccounts: capabilities.includes(KEPT_CLAUDE_CREATE),
    switchProvider,
    stagedTargetSelection:
      switchProvider && capabilities.includes(AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY),
    pickedAgentCommands:
      switchProvider && capabilities.includes(AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY),
    registeredAgents: capabilities.includes(
      STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
    )
  }
}

/** Whether this terminal's host can say what became of the account its Claude keeps. */
export function keepsClaudeAccounts(
  support: StructuredAgentSessionHostSupport | null,
  tab: MobileSessionTab | null
): boolean {
  return (
    support?.keepsAccounts === true &&
    tab?.type === 'terminal' &&
    (tab.agentStatus?.agentType ?? tab.launchAgent) === 'claude'
  )
}
