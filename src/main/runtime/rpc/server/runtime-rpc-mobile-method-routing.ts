import { DECLARED_RPC_CALLERS } from '../callers/declared-rpc-callers.generated'
import type { RpcMethodListedByHand } from '../callers/rpc-method-callers'
import { STAGED_FILE_SAVE_METHODS } from '../../../../shared/file-write/staged-file-save'
import { MOBILE_AGENT_SESSION_RPC_METHODS } from './runtime-rpc-mobile-agent-session-methods'
import { PAIRED_DESKTOP_METHODS } from './runtime-rpc-mobile-paired-desktop-methods'
import { MOBILE_BOT_RPC_METHODS } from './runtime-rpc-mobile-bot-methods'
import { MOBILE_FILE_RPC_METHODS } from './runtime-rpc-mobile-file-methods'
import { MOBILE_GITEA_RPC_METHODS } from './runtime-rpc-mobile-gitea-methods'
import { MOBILE_HOST_UPDATE_RPC_METHODS } from './runtime-rpc-mobile-host-update-methods'
import { MOBILE_MCP_SERVER_RPC_METHODS } from './runtime-rpc-mobile-mcp-server-methods'
import { MOBILE_ORCA_ACCOUNT_RPC_METHODS } from './runtime-rpc-mobile-orca-account-methods'
import { MOBILE_PROJECT_RPC_METHODS } from './runtime-rpc-mobile-project-methods'
import { DEFAULT_SCOPE_HOST_METHODS } from './runtime-rpc-mobile-tracker-methods'

// Execution-host routes follow the configured target; paired-desktop routes stay with the relaying Mac;
// default-scope-host routes follow the target, else the Mac's default host; provider calls run with the repo host's login.
// This table also defines mobile allowlisting. It holds each method's declared `callers.phone`, and the lists of domains not moved yet.
export type MobileRpcMethodRoute = 'execution-host' | 'paired-desktop' | 'default-scope-host'

const taskFileMethods = [
  'files.createFile',
  'files.list',
  'files.open',
  'files.pathsExist',
  'files.read',
  'files.readChunk',
  'files.readDir',
  'files.readDocPreview',
  'files.readPreview',
  'files.resolveTerminalPath',
  'files.search',
  'files.searchPaths',
  // Upload into a workspace folder (files.upload.staged.v1) and oversized text saves (files.mobile-write-staged.v1).
  'files.uploadBegin',
  'files.uploadCommit',
  ...Object.values(STAGED_FILE_SAVE_METHODS),
  'files.stat',
  'files.writeIfUnchanged',
  // The Files browser's New Folder, Rename, Duplicate and Delete on the workspace's host; no-clobber, and
  // owner-fenced like files.createFile. Gated on files.mobile-explorer-mutations.v1. Delete is permanent.
  'files.copy',
  'files.createDir',
  'files.delete',
  'files.rename'
] as const
export const MOBILE_TASK_FILE_METHODS: ReadonlySet<string> = new Set(taskFileMethods)

export const EXECUTION_HOST_METHODS = [
  ...MOBILE_ORCA_ACCOUNT_RPC_METHODS,
  // A relayed phone asks the server itself for its own pairing; the server refuses any other caller.
  'pairing.delegatedMobileDevice.createOffer',
  'ui.getJiraQuickFilters',
  'ui.setJiraQuickFilters',
  'ui.getJiraSavedFilters',
  'ui.mutateJiraSavedFilters',
  // Saved agy accounts belong to the host whose chats run agy.
  'accounts.antigravityList',
  'accounts.antigravitySelect',
  'agent.launch',
  'agent.launchReplay',
  // Agent ids, chat records and transcripts live on the host that runs the agent.
  'agent.list',
  'agent.read',
  'agent.send',
  'agent.show',
  'clientWrite.answer',
  'agent.wait',
  // Read state lives with the host whose worktree.ps reports it.
  'agentActivity.clear',
  'agentActivity.setRead',
  'agentTeams.prepareLaunch',
  'agentTeams.tmuxCompat',
  ...MOBILE_BOT_RPC_METHODS,
  ...MOBILE_MCP_SERVER_RPC_METHODS,
  ...MOBILE_HOST_UPDATE_RPC_METHODS,
  // A bot chat's Slack thread switch and its posts' Retry, Dismiss and Delete, on the bot's host.
  'connector.slackMirror.set',
  'connector.slackMirror.post',
  'connector.slackMirror.status',
  // Transcripts live on the host that ran the agent, which is also where resume launches it.
  'aiVault.listSessions',
  'aiVault.prepareSessionHandoffPrompt',
  'aiVault.prepareSessionResume',
  'aiVault.resolveSessionTitles',
  'aiVault.searchSessions',
  'aiVault.searchStatus',
  'automation.list',
  'automation.show',
  'automation.create',
  'automation.update',
  'automation.delete',
  'automation.runNow',
  'automation.runs',
  'browser.back',
  // Gated on browser.certificate-trust.v1; older hosts refuse it here, which the phone treats as unavailable.
  'browser.certificate.proceed',
  'browser.dialogAccept',
  'browser.dialogDismiss',
  'browser.forward',
  'browser.goto',
  'browser.keyboardInsertText',
  'browser.keypress',
  'browser.mouseClick',
  'browser.mouseDown',
  'browser.mouseMove',
  'browser.mouseUp',
  'browser.mouseWheel',
  // Answers a streamed page's permission, sign-in or open-app prompt on the host that asked; gated on browser.page-prompts.v1.
  'browser.pagePromptAnswer',
  // Read-only list so the phone can name a tab's profile and offer the host's profiles for a new tab.
  'browser.profileList',
  'browser.reload',
  'browser.screencast',
  'browser.screencast.ack',
  'browser.screencast.unsubscribe',
  // Gated on browser.mobile-stop.v1; older hosts refuse it here.
  'browser.stop',
  'browser.tabCreate',
  'browser.viewport',
  // Pasted images must land on the host whose terminal reads the path.
  'clipboard.abortImageUpload',
  'clipboard.appendImageUploadChunk',
  'clipboard.commitImageUpload',
  'clipboard.saveImageAsTempFile',
  'clipboard.startImageUpload',
  ...MOBILE_FILE_RPC_METHODS,
  'files.browseServerDir',
  'files.openDiff',
  'files.readChatImage',
  'files.readTerminalArtifact',
  'files.readTerminalArtifactChunk',
  'files.readTerminalArtifactPreview',
  // Files explorer search inside file contents; the host trims the reply to the phone's content budget.
  'files.statTerminalArtifact',
  // Phone edits of workspace files; the host's disk precondition refuses a save over a newer desktop change.
  'files.writeTerminalArtifact',
  // Shell and agent availability are facts about the machine that spawns the process.
  'host.gitBash.isAvailable',
  'host.platform',
  'host.pwsh.isAvailable',
  'host.wsl.isAvailable',
  'host.wsl.listDistros',
  'preflight.check',
  'preflight.detectAgents',
  'preflight.installedAgents',
  'preflight.detectRemoteAgents',
  'preflight.refreshAgents',
  'linear.resolveCurrentIssue',
  'markdown.readTab',
  'markdown.saveTab',
  'nativeChat.readSession',
  'nativeChat.subscribe',
  'nativeChat.unsubscribe',
  // Sender cards resolve on the host that owns the orchestration records.
  'orchestration.partyLocation',
  'orchestration.partyOpen',
  // A coordinator chat's worker prompts wait on the host that runs its workers.
  'orchestration.workerApprovalsSubscribe',
  'orchestration.workerApprovalsUnsubscribe',
  'orchestration.approvalAnswer',
  // Read-only: the chat's worker strip. Stop and Clear stay on the desktop (the host refuses a phone).
  'orchestration.workerDockRead',
  'orchestration.workerDockSubscribe',
  // A paired server's prompt waits on this computer for its person, as on its phone. Released phones'
  // per-agent server lists get method_not_found and hide; each server's switch is in Settings › Bots.
  'pairedServerAsks.list',
  'pairedServerAsks.decide',
  'pairedServerAsks.servers',
  // The worker's own host keeps it open and owns its countdown; older phones still report typing and viewing.
  'orchestration.workerTerminalUserInput',
  'orchestration.workerChatTouch',
  'orchestration.workerAutoClose',
  'orchestration.workerKeepOpen',
  ...MOBILE_PROJECT_RPC_METHODS,
  'settings.getAgentLaunch',
  // The host that owns the workspace scans its skills.
  'skills.discover',
  // SSH targets belong to the host that holds them; untargeted calls stay the Mac's own, as on the desktop.
  'ssh.connect',
  'ssh.getState',
  'ssh.listRemovedTargetLabels',
  'ssh.listTargetSummaries',
  'ssh.listTargets',
  // A targeted status is the server's own, so a server workspace gates on what that server supports.
  'status.get',
  'session.readTerminalScrollback',
  'session.tabs.activate',
  'session.tabs.close',
  'session.tabs.closeLifecycle',
  'session.tabs.createTerminal',
  'session.tabs.list',
  'session.tabs.openFile',
  'session.tabs.terminalShellChoices',
  'session.tabs.listAll',
  'session.tabs.move',
  ...(['session.tabs.reopenClosed'] as const),
  'session.tabs.subscribe',
  'session.tabs.subscribeAll',
  'session.tabs.unsubscribe',
  'session.tabs.unsubscribeAll',
  ...MOBILE_AGENT_SESSION_RPC_METHODS,
  'terminal.ackOutput',
  'terminal.adoptOrphans',
  'terminal.agentStatus',
  'terminal.clearBuffer',
  'terminal.close',
  'terminal.closeAll',
  'terminal.closeTab',
  'terminal.create',
  'terminal.createAgentSession',
  'terminal.ensureAgentSession',
  'terminal.focus',
  'terminal.inspectProcess',
  'terminal.isRunningAgent',
  'terminal.list',
  'terminal.multiplex',
  'terminal.openInputSession',
  'terminal.read',
  'terminal.rename',
  'terminal.send',
  'terminal.setDisplayMode',
  'terminal.subscribe',
  'terminal.unsubscribe',
  'terminal.updateViewport',
  'terminal.wait'
] as const satisfies readonly RpcMethodListedByHand[]

export const MOBILE_RPC_METHOD_ROUTES: ReadonlyMap<string, MobileRpcMethodRoute> = new Map([
  ...PAIRED_DESKTOP_METHODS.map((method) => [method, 'paired-desktop'] as const),
  ...DEFAULT_SCOPE_HOST_METHODS.map((method) => [method, 'default-scope-host'] as const),
  ...EXECUTION_HOST_METHODS.map((method) => [method, 'execution-host'] as const),
  ...Object.entries(DECLARED_RPC_CALLERS).flatMap(([method, { phone }]) =>
    phone === 'refused' ? [] : [[method, phone] as const]
  )
])
