import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { BotShareDevices } from '../../bots/team-share/bot-share-access'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type { AgentUsageLimits } from '../agent-session/agent-usage-limits-contract'
import type { RuntimeAccountController } from '../agent-session/environment/runtime-account-controller'
import type { AgentSessionClaimSigner } from '../agent-session/ownership/agent-session-claim-identity'
import type { AgentSessionRecordStore } from '../agent-session/records/agent-session-record-store'
import type { AgentSessionRecordStoreLocation } from '../agent-session/records/agent-session-record-store-slot'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeBrowser } from '../browser/runtime-browser-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { RuntimeMachineName } from '../hosts/platform-probe/runtime-machine-name'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { Late } from '../parts/late'
import type { RuntimeInputs } from '../parts/runtime-inputs'
import type { RuntimeProjects } from '../repositories/runtime-projects-contract'
import type { ChatTabs } from '../session-tabs/chat/chat-tabs-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { RuntimeCommands } from './runtime-commands-contract'
import type { RuntimeKey } from './runtime-key'
import type { RuntimeStore } from './runtime-store-contract'

/** The store, the inputs, and what identifies this runtime. */
export type RuntimeHost = {
  readonly runtimeId: `${string}-${string}-${string}-${string}-${string}`
  readonly startedAt: number
  readonly store: RuntimeStore | null
  readonly agentSessionClaimSigner: AgentSessionClaimSigner
  readonly accounts: RuntimeAccountController
  /** The RPC server's teammate devices of shared bots, set as it is made; null without one. */
  readonly botShareDevices: BotShareDevices | null
  readonly machineName: RuntimeMachineName
  readonly ownStoreInstallationId: string | undefined
  /** What the host passed in, with its defaults. */
  readonly inputs: RuntimeInputs
  /** Names this runtime in the maps kept per runtime; there is nothing to call on it. */
  readonly key: RuntimeKey
  /** The whole runtime, for code that still takes all of it; do not add uses. */
  readonly service: OrcaRuntimeService

  requireStore(): RuntimeStore
  /** This store's installationId; cross-store records name their parent's store by it. */
  readStoreInstallationId(): Promise<string | undefined>
  getStartedAt(): number
  getStatus(): RuntimeStatus
  getLocalProvider(): IPtyProvider | null
  /** The local record store as every opener of this runtime opens it. */
  recordStoreLocation(): AgentSessionRecordStoreLocation
  /** Admission needs only the ledger; a later chat host must reuse this store. */
  openAgentSessionRecordStore(): Promise<AgentSessionRecordStore>
  setOwnStoreInstallationId(id: string | undefined): void
  isPureClientPartitionExcluded(hostId: string): boolean
  /** Synchronous on every hook status row change, including clears. */
  readonly subscribeAgentStatusRowChanges: RuntimeInputs['subscribeAgentStatusRowChanges']
  /** This computer's own name for the view of a teammate's workspace. */
  pairedDeviceName(deviceId: string): string | null
}

export type RuntimeHostDeps = {
  service: OrcaRuntimeService
  inputs: RuntimeInputs
  window: RuntimeWindow

  records: Late<TerminalRecords, 'leaves' | 'windowTabs'>
  events: Late<RuntimeEvents, 'mobileNotifications'>
  agents: Late<PaneAgents, 'agentProjections'>
  browser: Late<RuntimeBrowser, 'browserHostBindings'>
  layout: Late<WorkspaceLayouts, 'remoteServerLayouts'>
  chats: Late<ChatTabs, 'teammateHomeBots'>
  commands: Late<
    RuntimeCommands,
    'advertisedCapabilities' | 'clientSettings' | 'startPullRequestWatches'
  >
  usageLimits: Late<AgentUsageLimits, 'onClaudeAccountSelected'>
  projects: Late<RuntimeProjects, 'worktreeLineage'>
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_HOST_API = [
  'botShareDevices',
  'getAcceptedAgentReply',
  'getAgentStatusSnapshotFn',
  'getClientDefaultScopeHost',
  'getClientSettings',
  'getLocalProvider',
  'getMemorySnapshot',
  'getRuntimeId',
  'getStartedAt',
  'getStatsSummary',
  'getStatus',
  'hasPairedRemoteClients',
  'machineNameReady',
  'noteAgentLaunchClientReady',
  'noteAgentLaunchStartupSettled',
  'onPtyStopped',
  'openAgentSessionRecordStore',
  'openedAgentSessionRecordStore',
  'pairedDeviceAccount',
  'pairedDeviceName',
  'peekStore',
  'publishingServerName',
  'readMachineName',
  'readObservedAgentStatusPaneIdentityFn',
  'readStoreInstallationId',
  'readWorktreeRoot',
  'requireStore',
  'servesWithoutWindow',
  'setHasPairedRemoteClients',
  'shouldRelayTerminalBrowserOpens',
  'subscribeAgentStatusRowChanges'
] as const
