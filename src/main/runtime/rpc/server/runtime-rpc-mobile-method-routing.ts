import { DECLARED_RPC_CALLERS } from '../callers/declared-rpc-callers.generated'
import type { RpcMethodListedByHand } from '../callers/rpc-method-callers'
import { STAGED_FILE_SAVE_METHODS } from '../../../../shared/file-write/staged-file-save'
import { MOBILE_AGENT_SESSION_RPC_METHODS } from './runtime-rpc-mobile-agent-session-methods'
import { PAIRED_DESKTOP_METHODS } from './runtime-rpc-mobile-paired-desktop-methods'
import { MOBILE_BOT_RPC_METHODS } from './runtime-rpc-mobile-bot-methods'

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
  'ui.getJiraQuickFilters',
  'ui.setJiraQuickFilters',
  'ui.getJiraSavedFilters',
  'ui.mutateJiraSavedFilters',
  // Saved agy accounts belong to the host whose chats run agy.
  'accounts.antigravityList',
  'accounts.antigravitySelect',
  ...MOBILE_BOT_RPC_METHODS,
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
  ...taskFileMethods,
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
  // The worker's own host keeps it open and owns its countdown; older phones still report typing and viewing.
  'orchestration.workerTerminalUserInput',
  'orchestration.workerChatTouch',
  'orchestration.workerAutoClose',
  'orchestration.workerKeepOpen',
  'settings.getAgentLaunch',
  // Default agent, arguments and environment on the host that launches them; gated by AGENT_LAUNCH_SETTINGS_MOBILE_CAPABILITY.
  'settings.mutateAgentLaunch',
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
  ...EXECUTION_HOST_METHODS.map((method) => [method, 'execution-host'] as const),
  ...Object.entries(DECLARED_RPC_CALLERS).flatMap(([method, { phone }]) =>
    phone === 'refused' ? [] : [[method, phone] as const]
  )
])
