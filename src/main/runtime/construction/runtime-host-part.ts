import { stopOpenCodeChats } from '../../opencode/accounts/opencode-account-removal'
import { randomUUID } from 'node:crypto'
import type { MemorySnapshot, StatsSummary } from '#shared/diagnostics/process-stats-types'
import {
  getSettingsFocusedExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { BotShareDevices } from '../../bots/team-share/bot-share-access'
import {
  isTeammateViewDevice,
  viewerDeviceOfView
} from '../../bots/team-share/teammate-view-caller'
import { collectMemorySnapshot } from '../../memory/collector'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { RuntimeAccountController } from '../agent-session/environment/runtime-account-controller'
import { recoverStructuredSessionQuestions } from '../agent-session/lifecycle/structured-session-question-recovery'
import {
  createEphemeralAgentSessionClaimSigner,
  type AgentSessionClaimSigner
} from '../agent-session/ownership/agent-session-claim-identity'
import type { AgentSessionRecordStore } from '../agent-session/records/agent-session-record-store'
import {
  openAgentSessionRecordStoreOnce,
  peekOpenedAgentSessionRecordStore,
  type AgentSessionRecordStoreLocation
} from '../agent-session/records/agent-session-record-store-slot'
import { localAgentSessionRecordStoreLocation } from '../agent-session/records/local-agent-session-record-store-startup-open'
import {
  MACHINE_NAME_PUBLISH_WAIT_MS,
  RuntimeMachineName
} from '../hosts/platform-probe/runtime-machine-name'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { RuntimeInputs } from '../parts/runtime-inputs'
import type { PairedDeviceAccountLookup } from '../rpc/server/pairing/device-entry'
import { createAgentLaunchRecordWarmupGate } from './agent-launch-record-warmup-gate'
import type { RuntimeHost, RuntimeHostDeps } from './runtime-host-contract'
import { readRuntimeStatus } from './runtime-status-read'
import type { RuntimeKey } from './runtime-key'
import type { RuntimeStore } from './runtime-store-contract'

export class RuntimeHostPart implements RuntimeHost {
  readonly runtimeId = randomUUID()
  readonly startedAt = Date.now()
  readonly key: RuntimeKey
  readonly service: OrcaRuntimeService
  readonly inputs: RuntimeInputs
  readonly store: RuntimeStore | null
  readonly agentSessionClaimSigner: AgentSessionClaimSigner
  readonly accounts = new RuntimeAccountController(
    (change) => this.deps.usageLimits().onClaudeAccountSelected(change),
    async (accountId) => {
      const provider = this.getLocalProvider()
      if (!provider) {
        throw new Error('Could not check running terminals. Try again.')
      }
      const processes = await provider.listProcesses({ includeUnrouted: true })
      const terminal = processes.find((process) => process.openCodeProfileId === accountId)
      if (terminal) {
        const { leaves, windowTabs } = this.deps.records()
        const leaf = Array.from(leaves.values()).find((entry) => entry.ptyId === terminal.id)
        const title =
          leaf &&
          (leaf.paneTitle || windowTabs.get(leaf.tabId)?.title || leaf.title || leaf.lastOscTitle)
        const handle = terminal.terminalHandle || terminal.id
        throw new Error(
          `Close terminal ${title ? `“${title}” (${handle})` : handle} before removing this OpenCode account.`
        )
      }
      await stopOpenCodeChats(accountId)
    }
  )
  readonly machineName = new RuntimeMachineName(() => this.store?.getSettings?.().machineName)
  botShareDevices: BotShareDevices | null = null
  ownStoreInstallationId: string | undefined

  readonly getAgentStatusSnapshotFn: RuntimeInputs['getAgentStatusSnapshot']
  readonly readObservedAgentStatusPaneIdentityFn: RuntimeInputs['readObservedAgentStatusPaneIdentity']
  readonly onPtyStopped: RuntimeInputs['onPtyStopped']
  /** The agent's full final reply for that finished lead turn; status rows carry only a capped preview. */
  readonly getAcceptedAgentReply: RuntimeInputs['getAcceptedAgentReply']
  readonly subscribeAgentStatusRowChanges: RuntimeInputs['subscribeAgentStatusRowChanges']

  private readHasPairedRemoteClients: (() => boolean | Promise<boolean>) | null = null
  private readonly agentLaunchRecordWarmup = createAgentLaunchRecordWarmupGate({
    isOpen: () => peekOpenedAgentSessionRecordStore() !== null,
    open: () => this.openAgentSessionRecordStore()
  })

  constructor(private readonly deps: RuntimeHostDeps) {
    const { service, inputs } = deps
    this.key = service
    this.service = service
    this.inputs = inputs
    this.store = inputs.store
    this.agentSessionClaimSigner =
      inputs.agentSessionClaimSigner ?? createEphemeralAgentSessionClaimSigner(this.runtimeId)
    this.getAgentStatusSnapshotFn = inputs.getAgentStatusSnapshot
    this.readObservedAgentStatusPaneIdentityFn = inputs.readObservedAgentStatusPaneIdentity
    this.onPtyStopped = inputs.onPtyStopped
    this.getAcceptedAgentReply = inputs.getAcceptedAgentReply
    this.subscribeAgentStatusRowChanges = inputs.subscribeAgentStatusRowChanges
  }

  getRuntimeId(): string {
    return this.runtimeId
  }

  getStartedAt(): number {
    return this.startedAt
  }

  getStatus(): RuntimeStatus {
    return readRuntimeStatus(this, this.deps)
  }

  requireStore(): RuntimeStore {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    return this.store
  }

  /** Non-throwing store read for fallback RPC paths that must degrade to null when store-less. */
  peekStore(): RuntimeStore | null {
    return this.store
  }

  readStoreInstallationId(): Promise<string | undefined> {
    return this.deps.projects().worktreeLineage.readStoreInstallationId()
  }

  setOwnStoreInstallationId(id: string | undefined): void {
    if (id && this.ownStoreInstallationId !== id) {
      this.ownStoreInstallationId = id
      this.deps.window.windowOwnership.scheduleMembershipReconcile()
    }
  }

  isPureClientPartitionExcluded(hostId: string): boolean {
    return this.deps.layout().remoteServerLayouts.isPartitionExcludedFromLocalCaches(hostId)
  }

  readMachineName(): string {
    return this.machineName.read()
  }

  /** Bound machine-name lookup; slow lookups temporarily publish hostname, then their result on the next read. */
  machineNameReady(): Promise<void> {
    return this.machineName.readyWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
  }

  /** Sharing refusals name a headless server; null keeps a desktop's device wording. */
  publishingServerName(): string | null {
    return this.deps.window.headlessServer ? this.readMachineName() : null
  }

  /** A serve or orcad host: no owner window here ever answers a card. */
  readonly servesWithoutWindow = (): boolean => this.deps.window.graphAuthority.servesHeadless

  shouldRelayTerminalBrowserOpens(): boolean {
    return this.deps.window.graphAuthority.isHeadless
  }

  // The owner's view of a teammate's workspace is a device on this computer, named as it is.
  pairedDeviceName(deviceId: string): string | null {
    return isTeammateViewDevice(deviceId) && !viewerDeviceOfView(deviceId)
      ? this.readMachineName()
      : this.inputs.getPairedDeviceName(deviceId)
  }

  /** The Orca account a paired device says it is signed in to; null when it named none. */
  readonly pairedDeviceAccount: PairedDeviceAccountLookup = (...args) =>
    this.inputs.getPairedDeviceAccount(...args)

  /** Reports whether this host has any authenticated off-computer paired clients (#74772). */
  setHasPairedRemoteClients(read: () => boolean | Promise<boolean>): void {
    this.readHasPairedRemoteClients = read
  }

  async hasPairedRemoteClients(): Promise<boolean> {
    return (await this.readHasPairedRemoteClients?.()) === true
  }

  getClientSettings() {
    return this.deps.commands().clientSettings.get()
  }

  /** The "New projects open on" host, which desktop's Linear and Jira pages read from. */
  getClientDefaultScopeHost(): ExecutionHostId {
    return getSettingsFocusedExecutionHostId(this.store?.getSettings?.())
  }

  // Asked each time: attachMainWindowServices replaces the initial provider with the daemon adapter later.
  getLocalProvider(): IPtyProvider | null {
    return this.inputs.getLocalProvider ? this.inputs.getLocalProvider() : null
  }

  getStatsSummary(): StatsSummary | null {
    return this.inputs.stats?.getSummary() ?? null
  }

  getMemorySnapshot(): Promise<MemorySnapshot> {
    return collectMemorySnapshot(this.requireStore())
  }

  recordStoreLocation(): AgentSessionRecordStoreLocation {
    return localAgentSessionRecordStoreLocation(
      this.inputs.legacyStructuredSessionTabIds,
      this.deps.chats().teammateHomeBots
    )
  }

  async openAgentSessionRecordStore(): Promise<AgentSessionRecordStore> {
    const opened = await openAgentSessionRecordStoreOnce(this.recordStoreLocation())
    recoverStructuredSessionQuestions(this.deps.events().mobileNotifications, opened)
    return opened.store
  }

  /** Return the already-open record store without waiting. */
  readonly openedAgentSessionRecordStore = peekOpenedAgentSessionRecordStore

  /** Startup settled; opening still waits for a launch-capable client. */
  noteAgentLaunchStartupSettled(): void {
    this.agentLaunchRecordWarmup.startupSettled()
    // Retry only: watches are admitted by the host's serving milestone, which this timer can precede.
    this.deps.commands().startPullRequestWatches()
  }

  /** Warm up before the first client launch so that launch does not open the record. */
  noteAgentLaunchClientReady(): void {
    this.agentLaunchRecordWarmup.launchClientReady()
  }
}
