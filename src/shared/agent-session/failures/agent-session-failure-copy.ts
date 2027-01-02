import {
  CLAUDE_PROFILE_MISSING_MESSAGE,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE
} from '../../agent-accounts/claude/claude-profile-routing'
import type { AgentSessionRefusalReference } from './agent-session-wire-refusals'
import { agentSessionRefusalAgentInstallation } from './agent-session-write-failure'
import type { AgentCliInstallationProblem } from '../../agent-launch/catalog/agent-cli-installation-problem'
import { LAUNCH_PREPARATION_COPY } from './agent-session-wsl-offline'
import { tuiAgentDisplayName } from '../../agent-launch/catalog/tui-agent-display-names'
// Share whole English sentence pieces: the host interpolates them; desktop translates each with the same fallback.

/** Sentences a refusal notice shows too, so a chat says them one way. */
export const TERMINAL_AGENT_HOLDS_CHAT = 'This chat is still open in a terminal agent.'
export const QUIT_TERMINAL_AGENT = 'Quit that agent to continue the chat here.'
export const START_NEW_CHAT = 'Start a new chat to continue.'
export const BACKGROUND_TASKS_RUNNING = 'Background tasks are still running.'
export const WAIT_FOR_BACKGROUND_TASKS = 'Wait for the background tasks to finish.'
export const AGENT_STARTING = 'The agent is still starting.'
export const WAIT_FOR_START = 'Wait for the agent to finish starting.'
export const AGENT_STILL_WORKING = 'The agent is still working.'

/** Whole translatable pieces; the host fills agent (name or theAgent) and command (conversation command name) in English. */
export const AGENT_SESSION_FAILURE_COPY = {
  theAgent: 'The agent',
  forkOriginalMissing:
    '{{agent}} could not find this response in the original chat. Open it and fork from there.',
  forkOriginalUnavailable:
    '{{agent}} cannot fork this response in the original chat. Open it and fork from there.',
  forkOriginalMissingNamed:
    '{{agent}} could not find this response in "{{detail}}". Open that chat and fork from there.',
  forkOriginalUnavailableNamed:
    '{{agent}} cannot fork this response in "{{detail}}". Open that chat and fork from there.',
  forkOriginalLatestOnly:
    '{{agent}} can only fork the latest response in the original chat. Open that chat and fork its latest response once it has finished.',
  forkOriginalLatestOnlyNamed:
    '{{agent}} can only fork the latest response in "{{detail}}". Open that chat and fork its latest response once it has finished.',
  unconfirmed: "Couldn't confirm whether this was sent. It hasn't been resent.",
  providerStartFailed: '{{agent}} stopped before it finished starting.',
  providerStoppedWhileStarting: '{{agent}} stopped while starting.',
  savedConversationMissing: "{{agent}} couldn't find this chat's saved conversation.",
  runCommandAgain: 'Run /{{command}} again.',
  sendToTryAgain: 'Send your message to try again.',
  sendAgainToTryOnceMore: 'Send your message again to try once more.',
  couldNotStart: "{{agent}} couldn't start.",
  couldNotRestart: "{{agent}} couldn't restart.",
  startProgramMissing: "A program it needs wasn't found on the computer running this chat.",
  startProgramMissingStep:
    'Check that {{agent}} starts in a terminal there, then send your message again.',
  startNotAllowed:
    "Orca wasn't allowed to run a program or use a folder on the computer running this chat.",
  startNotAllowedStep: 'Check the permissions there, then send your message again.',
  startStorageFull: 'Orca has no storage space left on the computer running this chat.',
  startStorageFullStep: 'Free some up, then send your message again.',
  startFolderNotPrivate: "The {{folder}} folder in Orca's data folder isn't private.",
  startFolderNotPrivateStep:
    'Let only the user who runs Orca own and open it, then send your message again.',
  startNoAnswer: 'The computer running this chat took too long.',
  startNoAnswerStep: 'Check whether it is overloaded, then send your message again.',
  startNoAnswerHint: 'On Linux, its user service (systemd) may not be answering.',
  startServiceRestarted: "Orca's background service restarted while this chat was starting.",
  startModelProviderMissing:
    "{{agent}} can't find this chat's model provider. Add it back to config.toml, or start a new chat.",
  startServerLog:
    "The server's log has more: logs/orcad.trace.ndjson in Orca's data folder on that computer.",
  mcpServerFailed: 'The {{server}} MCP server failed to connect. Reconnect it or remove it.',
  cliTooOld:
    'Your {{agent}} CLI on {{host}} is {{installedVersion}}. Chats need {{minimumVersion}} or newer.',
  startTimedOut: '{{agent}} took too long to start (no response to {{method}} after {{seconds}}s).',
  startTimedOutKeepsHappening:
    'If this keeps happening, the computer running this chat may be overloaded.',
  argumentsUnsupportedOption: 'Saved Arguments contain an unsupported option ({{option}}).',
  argumentsMissingValue: 'Saved Arguments need a value for {{option}}.',
  argumentsMultipleValues: 'Saved Arguments give {{option}} more than one value.',
  argumentsPositionalPrompt: 'Saved Arguments include a prompt.',
  editSavedArguments: 'Edit them in Settings > Agents > Arguments.',
  terminalAgentHoldsChat: TERMINAL_AGENT_HOLDS_CHAT,
  quitTerminalAgent: QUIT_TERMINAL_AGENT,
  startNewChat: START_NEW_CHAT,
  notSignedIn: '{{agent}} is not signed in.',
  claudeSystemNotSignedIn:
    "Claude isn't signed in. Run `{{loginCommand}}`, or choose an account in Claude Accounts settings.",
  claudeManagedNotSignedIn:
    "This Claude account isn't signed in. Sign in again in Claude Accounts settings.",
  codexSystemNotSignedIn: "Codex isn't signed in. Run `{{loginCommand}}`.",
  codexManagedNotSignedIn:
    "This Codex account isn't signed in. Sign in again in Codex Accounts settings.",
  antigravityNotSignedIn:
    "Antigravity isn't signed in. Sign in under Settings → Accounts → Antigravity. Then send your message again.",
  antigravitySystemNotSignedIn:
    "Antigravity isn't signed in. Sign in by running `agy` on the computer running this chat, then send your message again.",
  antigravityAuthUnreachable: "Antigravity couldn't reach Google to verify your sign-in.",
  agentCommandNotSignedIn:
    'Sign in to {{agent}} with `{{loginCommand}}` on the computer running this chat.',
  interactiveAgentNotSignedIn:
    'Sign in to {{agent}} by running `{{loginCommand}}` and using `{{slashCommand}}` on the computer running this chat.',
  agentNotSignedIn: 'Sign in to {{agent}}.',
  cliMissing:
    "{{agent}} wasn't found on the computer running this chat. Install it, or check its Command in Settings → Agents.",
  cliMissingInWslDistro:
    "{{agent}} isn't installed in the WSL distro {{distro}}. Install it inside {{distro}}, or check its Command in Settings → Agents.",
  signInFirst: 'Sign in first.',
  signInThenRunCommand: 'Sign in, then run /{{command}} again.',
  signInThenSend: 'Sign in, then send your message again.',
  thenSendAgain: 'Then send your message again.',
  historyTooLarge: "This conversation's history is too large to restore here.",
  managedAccountEnvOverride:
    'This Claude launch sets its own Anthropic sign-in variables. Remove them to use a managed Claude account.',
  accountSwitchInProgress:
    "{{agent}}'s setup is changing on this host. Try again after it finishes.",
  managedAccountUnsupported:
    'While a Claude account is added in WSL, Claude chats need a Windows Claude account.',
  launchFolderMissing:
    'The folder this chat ran in no longer exists. Restore it to continue this chat.',
  historyInOtherAccount:
    "This chat's history is in another Claude account. Switch back to that account to continue it.",
  claudeAccountFolderMissing: CLAUDE_PROFILE_MISSING_MESSAGE,
  claudeAccountSetupFailed: CLAUDE_PROFILE_SETUP_FAILED_MESSAGE,
  codexSystemHomeMissing:
    'The Codex CLI login’s folder was missing when this chat tried to start. On the computer running this chat, use a terminal with the same HOME as this chat and run `cd "$HOME" && env -u CODEX_HOME -u CODEX_SQLITE_HOME codex app-server` with the same supported Codex installation. Once Codex has created ~/.codex, stop that command and retry the chat.',
  agentCommandNotRunnable:
    "{{agent}}'s Command in Settings → Agents must start with a program Orca can find. Variables, pipes and other shell syntax aren't supported; use the Environment setting for variables. Change it or reset it.",
  agentCommandNotPlain:
    "{{agent}}'s Command in Settings → Agents must be a plain program, without pipes or variables. Variables go under Environment.",
  agentCommandFailed:
    "{{agent}}'s Command in Settings → Agents didn't start {{agent}}: {{detail}}. Change it or reset it.",
  runtimeNotInstalled:
    "{{agent}} isn't installed on the computer running this chat. Install it from the chat in a current version of Orca.",
  autoPermissionUnavailable:
    "{{agent}} doesn't offer Approve for me on this computer or account. Choose another permission, then retry your message.",
  fullAccessAsRoot:
    "{{agent}} won't use Full access while it runs as root. Choose another permission for {{agent}} in Settings → Agents for the computer running this chat, then start a new chat.",
  botToolsNeedStatusHooks:
    "{{agent}} bots need Agent status hooks: they are how a bot's tools act as the bot. Turn them on for {{agent}} in Settings → Agents, then start a new chat.",
  botToolsGatewayOutdated:
    "{{agent}}'s gateway is still running an older copy of Orca's plugin, so this bot's tools can't act as the bot. Run `hermes gateway stop`, then start a new chat.",
  ...LAUNCH_PREPARATION_COPY,
  // What a host records: older apps translate only these words, so apps show a newer sentence instead.
  conversationOpenElsewhere:
    'Another Codex window, terminal or chat has this conversation open. Close it there and try again.',
  conversationHeldByOrcaServer:
    "Orca's own Codex server still holds this conversation. Close your other Codex chats, wait about two minutes, then try again.",
  claudeBackgroundSessionOwned:
    'Claude is already running this conversation in a background session; to continue here, find it with `claude agents` and stop it, which interrupts its work.',
  conversationOpenInTerminal:
    '{{agent}} is already running this conversation in another terminal. Quit {{agent}} there or close that terminal to continue here.',
  chooseClaudeAccount: 'Choose or add one in Claude Accounts settings.',
  chooseClaudeAccountThenRunCommand:
    'Choose or add one in Claude Accounts settings, then run /{{command}} again.',
  chooseClaudeAccountThenSend:
    'Choose or add one in Claude Accounts settings, then send your message again.',
  providerExitedRow:
    '{{agent}} stopped while this response was in progress. You can continue in this conversation.',
  providerExitedRejection: '{{agent}} stopped before this message was sent.',
  providerExitedAnswer:
    '{{agent}} has stopped, so your answer was not sent. Send a message to continue.',
  claudeEffortInvalid:
    'Claude effort is invalid; choose low, medium, high, xhigh, or max and send again.',
  modelUnavailable: "{{agent}} couldn't use {{detail}}. Pick another model and send again.",
  selectedModel: 'the selected model',
  providerUnavailable:
    "{{agent}} couldn't respond because the service is busy. Pick another model, or wait a little and send again.",
  providerSafetyStopped:
    '{{agent}} stopped this response after a safety check. Review your request and send again.',
  // Only a view says these: the host records the sentence above, which is true wherever it is passed on.
  providerSafetyStoppedInChat:
    '{{agent}} stopped this response after a safety check. Rephrase your message. If it keeps happening, send /clear to start fresh.',
  providerSafetyStoppedInGroup:
    '{{agent}} stopped this response after a safety check. Rephrase your message. If it keeps happening, start a new thread.',
  providerResponseFailed:
    "{{agent}} couldn't finish this response. Open Details for more information.",
  providerResponseFailedQuoted: "{{agent}} couldn't finish this response: {{detail}}.",
  permissionCheckUnavailable:
    "{{agent}} couldn't check tool permissions. Some actions did not run. You can continue in this chat.",
  modelNotSelected:
    '{{agent}} has no model selected. Check your model selection and {{agent}} sign-in, then send again.',
  modelUnavailableUpdate:
    "{{agent}} couldn't use {{detail}}. Update {{agent}} to {{minimumVersion}} or later to keep it after a restart, or pick another model and send again.",
  providerRejected: "{{agent}} didn't accept this message.",
  pluginInputRequired:
    '{{agent}} stopped because the "{{plugin}}" plugin is waiting for input in a terminal pane. Disable the plugin for chat sessions, or run the task in a {{agent}} terminal.',
  providerRejectedQuoted: "{{agent}} didn't accept this message: {{detail}}.",
  attachmentEmpty: 'An image on this message is empty, so the message was not sent.',
  attachmentTooLarge: 'An image on this message is too large, so the message was not sent.',
  attachmentLargerThan:
    'An image on this message is larger than {{size}} MB, so the message was not sent.',
  attachmentTooMany: 'This message has too many images, so it was not sent.',
  attachmentAtMost:
    '{{agent}} accepts at most {{limit}} images in one message, so this message was not sent.',
  attachmentTotalTooLarge:
    'The images on this message are too large together, so the message was not sent.',
  attachmentTotalMoreThan:
    'The images on this message add up to more than {{size}} MB, so the message was not sent.',
  attachmentUnsupportedType:
    '{{agent}} accepts only PNG, JPEG, GIF, and WebP images, so this message was not sent.',
  attachmentNotAFile: "An image on this message isn't a file, so the message was not sent.",
  attachmentNoSource: 'An image on this message has no file to send, so the message was not sent.',
  attachmentInvalid: "An attachment on this message can't be sent to the agent.",
  attachmentsExpired: '{{names}} expired.',
  attachmentUnreadable:
    "An attachment on this message couldn't be read, so the message was not sent.",
  emptyMessage: 'This message is empty, so it was not sent.',
  commandUnavailable: "This command isn't available in {{agent}} chats, so it was not sent.",
  queueFull: 'Too many messages were waiting for the agent, so this one was not sent.',
  writeFailed: "Orca couldn't hand this message to the agent, so it was not sent.",
  cancelled: 'This message was withdrawn before the agent started it.',
  chatClosed: 'The chat closed before this message was sent.',
  hostRestarted: 'Orca restarted before this message was sent.',
  notDelivered: 'This message was not delivered.',
  notDeliveredSendAgain: 'This message was not delivered. Send it again to continue.',
  commandRefused: "This command didn't run.",
  commandRefusedTryAgain: "This command didn't run. Try it again.",
  // What kept a command from running, in the words its refusal has everywhere.
  backgroundTasksRunning: BACKGROUND_TASKS_RUNNING,
  waitForBackgroundTasks: WAIT_FOR_BACKGROUND_TASKS,
  agentStarting: AGENT_STARTING,
  waitForStart: WAIT_FOR_START,
  agentStillWorking: AGENT_STILL_WORKING,
  runCommandWhenDone: "Run /{{command}} when it's done.",
  commandAfterAnswer: "Answer the agent's question or approval, then run /{{command}}.",
  contextFull: 'Context is full.',
  contextFullNotFreed:
    'Context is full, and compacting could not free enough space. Start a new chat, or shorten large instruction files such as CLAUDE.md.',
  compactionFailed: 'Compaction failed.',
  compactionFailedQuoted: 'Compaction failed: {{detail}}.',
  compactionTooFewMessages: 'Compaction failed: there are too few earlier messages to compact.',
  compactionNotEnoughFreed: 'Compaction failed: it could not free enough space.',
  compactionMediaTooLarge: 'Compaction failed: the attached images or files are too large.',
  compactionUnconfirmed: 'Compaction completion is unconfirmed.',
  cancelUnconfirmed: 'Cancellation was not confirmed.',
  stopRefused: "{{agent}} didn't stop.",
  stopRefusedQuoted: "{{agent}} didn't stop: {{detail}}.",
  couldNotStop: "Couldn't stop {{agent}}.",
  couldNotStopTheAgent: "Couldn't stop the agent.",
  noTurnToStop: '{{agent}} had no turn running to stop.',
  backgroundTaskNotStopped: "The background task wasn't stopped.",
  backgroundTasksNotStopped: "The background tasks weren't stopped.",
  answerUnconfirmed: 'Your answer was recorded but the agent did not confirm it.',
  promptAnswerInvalidDate: '"{{field}}" needs a valid date (YYYY-MM-DD).',
  promptAnswerInvalidDateTime:
    '"{{field}}" needs a valid date and time with a time-zone offset (YYYY-MM-DDTHH:MM:SSZ).',
  promptAnswerInvalidValue: '"{{field}}" isn\'t a valid answer.',
  hostFault: "Orca ran into a problem, so this didn't go through.",
  hostFaultTryAgain: "Orca ran into a problem, so this didn't go through. Try again.",
  hostDiskFull: '{{agent}} stopped because the disk on the computer running this chat was full.',
  freeDiskSpace: 'Free up space on that disk, then try again.',
  hostStopped: '{{agent}} never finished starting, so Orca stopped it.',
  providerRateLimited: '{{agent}} is rate-limited and retrying.',
  providerRetrying: '{{agent}} hit a temporary problem and is retrying.',
  providerRetryingQuoted: '{{agent}} is retrying: {{detail}}.',
  providerRetryNumber: 'Retry {{attempt}}.',
  providerRetryNumberOf: 'Retry {{attempt}} of {{maxRetries}}.',
  providerRetryLastError: 'Last error: {{detail}}.',
  usageLimitReached: '{{agent}} hit its usage limit.',
  usageLimitReachedNamed: '{{agent}} hit its {{window}} limit.',
  usageLimitWindowSession: 'session',
  usageLimitWindowWeekly: 'weekly',
  usageLimitWindowWeeklyModel: 'weekly model',
  usageLimitWindowCredits: 'extra usage',
  usageLimitResetsAt: 'It resets at {{when}}.',
  usageLimitSendAfterReset: 'Send a message once it resets to continue.',
  previousExitUnverifiable: "Couldn't stop {{agent}} from before.",
  sessionNotRestored:
    "{{agent}} couldn't reopen its earlier session, so this chat continues in a new one. {{agent}} doesn't remember the earlier messages.",
  sessionRestoredWithHistory:
    "{{agent}} couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages.",
  sessionBackendChanged:
    'Antigravity is signed in differently now, so this chat continues in a new conversation that includes its earlier messages.',
  sessionReplacedForMcpServers:
    "This chat's saved conversation may have an outdated MCP server setup, so it continues in a new conversation with its earlier messages.",
  agentSwitchUnavailable:
    "{{targetAgent}} isn't available on the computer running this chat, so this chat stays on {{agent}}. Install {{targetAgent}} there or pick another agent.",
  agentSwitchNoAccount:
    "Couldn't switch to {{targetAgent}}: it isn't signed in here. Sign in to {{targetAgent}}, then send this message again. This chat is still on {{agent}}.",
  agentSwitchDropsApprovals:
    "{{targetAgent}} can't ask before it acts, so this chat stays on {{agent}} while it asks for approval.",
  agentSwitchFailed: "Couldn't switch agents, so this chat stays on {{agent}}."
} as const

export type AgentSessionFailureCopyId = keyof typeof AGENT_SESSION_FAILURE_COPY

export type AgentSessionFailureCopyValues = {
  /** Where the agent runs: "this computer", or the host's name. */
  host?: string
  installedVersion?: string
  minimumVersion?: string
  agent?: string
  targetAgent?: string
  plugin?: string
  command?: string
  loginCommand?: string
  slashCommand?: string
  detail?: string
  folder?: string
  /** The WSL distro a WSL host runs in, as its host record names it. */
  distro?: string
  /** A usage limit's name, from the `usageLimitWindow*` pieces. */
  window?: string
  /** When a usage limit resets, in the reader's clock. */
  when?: string
  option?: string
  limit?: string
  size?: string
  attempt?: string
  maxRetries?: string
  /** The MCP server the agent's own start rejection blamed (`failedMcpServer`). */
  server?: string
  /** A provider protocol method that got no answer, e.g. `thread/start`. */
  method?: string
  seconds?: string
  /** Attachment file names, already listed for the sentence. */
  names?: string
  /** A form field's title or key that failed validation. */
  field?: string
}

export type AgentSessionFailureSay = (
  id: AgentSessionFailureCopyId,
  values?: AgentSessionFailureCopyValues
) => string

/** `host` is the reader's name for the chat's host; the host itself can only say this computer. */
export function agentCliTooOldWords(
  { agent, installedVersion, minimumVersion }: AgentCliInstallationProblem,
  say: AgentSessionFailureSay,
  host = 'this computer'
): string {
  return say('cliTooOld', {
    agent: tuiAgentDisplayName(agent) ?? agent,
    host,
    installedVersion,
    minimumVersion
  })
}

/** A refusal's installation sentence; a refusal saved before `agentInstallation` is Codex's. */
export function agentCliInstallationFailureWords(
  refusal: AgentSessionRefusalReference | undefined,
  say: AgentSessionFailureSay,
  host?: string
): string | null {
  const agentInstallation = agentSessionRefusalAgentInstallation(refusal)
  if (agentInstallation) {
    return agentCliTooOldWords(agentInstallation, say, host)
  }
  const codexInstallation =
    refusal?.code === 'agent_session_operation_invalid' ? refusal.details?.codexInstallation : null
  if (!codexInstallation) {
    return null
  }
  const { installedVersion, minimumVersion } = codexInstallation
  return installedVersion === null
    ? say('cliMissing', { agent: 'Codex' })
    : agentCliTooOldWords({ agent: 'codex', installedVersion, minimumVersion }, say, host)
}

/** The host's words, and any surface without translations. */
export const sayAgentSessionFailureEnglish: AgentSessionFailureSay = (id, values = {}) => {
  const filled = new Map(Object.entries(values))
  // One pass over the template, so a provider's words are never read as a placeholder.
  return AGENT_SESSION_FAILURE_COPY[id].replace(
    /\{\{(\w+)\}\}/g,
    (placeholder, name: string) => filled.get(name) ?? placeholder
  )
}
