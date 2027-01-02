import { basename } from 'node:path'
import { existsSync } from 'node:fs'
import type { PtyFencedTerminationRequest } from '#shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { TerminalOscColorQueryReplyColors } from '#shared/terminal/protocol/queries/terminal-osc-color-reply'
import type { TerminalLimitUpdate } from '#shared/terminal/runtime-policy/terminal-limit-policy'
import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { HistoryManager } from '../../history/storage/history-manager'
import { supportsDaemonFencedTermination } from '../../protocol/daemon-fenced-kill-request'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonLaunchNoteChange } from '../../protocol/daemon-launch-note-protocol'
import {
  AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION,
  AGENT_SESSION_CREATE_OPERATION_DAEMON_PROTOCOL_VERSION,
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  GIT_CREDENTIAL_GUARD_HOST_PROTOCOL_VERSION,
  REPAINT_REQUEST_PROTOCOL_VERSION,
  supportsPtyStartupIngress
} from '../../protocol/daemon-protocol-version'
import { PROVIDER_SPAWN_PROTOCOL_VERSION } from '../../protocol/daemon-provider-process-protocol'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../../protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type {
  IPtyProvider,
  PtyProviderBufferSnapshotOptions,
  PtySignalDelivery,
  PtySpawnOptions
} from '../../../providers/pty/provider-contract'
import type { PtyProcessInspectionOptions } from '../../../providers/pty/process-inspection'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { SessionListingDaemon } from '../routing/daemon-unlisted-session'
import type { DaemonPtyAdapterOptions } from './daemon-pty-adapter-options'
import { createDaemonPtyAdapterParts } from './daemon-pty-adapter-parts'

type Parts = ReturnType<typeof createDaemonPtyAdapterParts>

/** One terminal daemon as a terminal provider. Each part owns one concern; see the parts file. */
export class DaemonPtyAdapter implements IPtyProvider {
  readonly protocolVersion: number
  private readonly client: DaemonClient
  private readonly parts: Parts
  readonly onData: Parts['events']['onData']
  readonly onExit: Parts['events']['onExit']
  readonly onBackgroundStreamEvent: Parts['events']['onBackgroundStreamEvent']
  readonly onWriteUnavailable: Parts['events']['onWriteUnavailable']

  constructor(opts: DaemonPtyAdapterOptions) {
    const { pidRecord = readDaemonPidRecord(opts.pidPath ?? null) } = opts
    this.parts = createDaemonPtyAdapterParts(opts, pidRecord)
    this.client = this.parts.client
    this.protocolVersion = this.client.protocolVersion
    const { events } = this.parts
    this.onData = events.onData
    this.onExit = events.onExit
    this.onBackgroundStreamEvent = events.onBackgroundStreamEvent
    this.onWriteUnavailable = events.onWriteUnavailable
  }

  // What this daemon's version supports
  supportsGitCredentialGuardHost = (): boolean =>
    this.protocolVersion >= GIT_CREDENTIAL_GUARD_HOST_PROTOCOL_VERSION
  supportsAgentSessionClaims = (): boolean =>
    this.protocolVersion >= AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION
  providesAgentSessionOwnerListings = (_ptyId: string): boolean => this.supportsAgentSessionClaims()
  supportsAgentSessionCreateOperations = (): boolean =>
    this.protocolVersion >= AGENT_SESSION_CREATE_OPERATION_DAEMON_PROTOCOL_VERSION
  supportsFencedTermination = (_id: string, requireIdle?: true): boolean =>
    supportsDaemonFencedTermination(this.protocolVersion, requireIdle)
  supportsForegroundObservation = (id: string): boolean =>
    this.parts.inspection.supportsForegroundObservation(id)
  supportsVisibleProjectionSnapshot = (): boolean =>
    this.parts.snapshots.supportsVisibleProjectionSnapshot()
  canProvideAuthoritativeBufferSnapshot = (id: string): boolean =>
    this.parts.snapshots.supportsAuthoritativeBufferSnapshots && this.hasPty(id)

  // Which daemon this is
  getDaemonIdentity = (): DaemonEndpointIdentity | null => this.client.getDaemonIdentity()
  getLastAuthenticatedDaemonIdentity = (): DaemonEndpointIdentity | null =>
    this.parts.audit.getLastAuthenticatedDaemonIdentity()
  getLatestObservedDaemonIdentity = (): DaemonEndpointIdentity | null =>
    this.client.getDaemonIdentity() ??
    this.client.getLastHelloDaemonIdentity() ??
    this.getLastAuthenticatedDaemonIdentity()
  onDaemonIdentityChanged: Parts['audit']['onDaemonIdentityChanged'] = (listener) =>
    this.parts.audit.onDaemonIdentityChanged(listener)
  getLastAuditObservation: Parts['audit']['getLastAuditObservation'] = () =>
    this.parts.audit.getLastAuditObservation()
  onAuditEligibilityObservation: Parts['audit']['onAuditEligibilityObservation'] = (listener) =>
    this.parts.audit.onAuditEligibilityObservation(listener)
  followSocket = (socketPath: string): void => {
    this.client.socketPath = socketPath
  }
  isRetainedForChats = (): boolean => this.client.getDaemonIdentity()?.retainedForChats === true
  onLegacyReleased = (listener: (retained: boolean) => void): (() => void) => (
    this.client.legacyReleaseListeners.add(listener),
    () => this.client.legacyReleaseListeners.delete(listener)
  )
  getProviderProcessClient = (): DaemonClient | null =>
    this.protocolVersion >= PROVIDER_SPAWN_PROTOCOL_VERSION ? this.client : null
  /** The relay RPCs ride the same client; null on daemons that don't offer them. */
  getProviderRelayClient = (): DaemonClient | null =>
    this.protocolVersion >= PROVIDER_RELAY_PROTOCOL_VERSION ? this.client : null

  // Starting and ending terminals
  spawn = (opts: PtySpawnOptions): Promise<PtySpawnResult> => this.parts.spawns.spawn(opts)
  attach = (id: string): Promise<PtySpawnResult> => this.parts.spawns.attach(id)
  didExitBeforeSpawnReply = (result: PtySpawnResult): boolean =>
    result.exitedBeforeSpawnReply === true
  shutdown: Parts['shutdowns']['shutdown'] = (id, opts) => this.parts.shutdowns.shutdown(id, opts)
  killFenced = (request: PtyFencedTerminationRequest) => this.parts.shutdowns.killFenced(request)
  clearTombstone = (sessionId: string): void => this.parts.shutdowns.clearTombstone(sessionId)
  shareSessionListingWith = (daemons: () => readonly SessionListingDaemon[]): void =>
    this.parts.shutdowns.shareSessionListingWith(daemons)
  reconcileOnStartup = (validWorktreeIds: Set<string>) =>
    this.parts.adoption.reconcileOnStartup(validWorktreeIds)
  fanoutSyntheticExits: Parts['exits']['fanoutSyntheticExits'] = (code, exit) =>
    this.parts.exits.fanoutSyntheticExits(code, exit)

  // What goes into a terminal
  prepareInput = (id: string): Promise<void> | undefined => this.parts.input.prepareInput(id)
  getPtyAvailability = (id: string): boolean | null => this.parts.input.getPtyAvailability(id)
  write = (id: string, data: string): boolean => this.parts.input.write(id, data)
  writeNumbered: NonNullable<IPtyProvider['writeNumbered']> = (id, data, frame, reply) =>
    this.parts.input.writeNumbered(id, data, frame, reply)
  writeWithSettlement = (id: string, data: string, policy?: 'typing') =>
    this.parts.input.writeWithSettlement(id, data, policy)
  resize = (id: string, cols: number, rows: number, cell?: PtyCellSize): void =>
    this.parts.input.resize(id, cols, rows, cell)
  clearBuffer = (id: string): Promise<void> => this.parts.input.clearBuffer(id)
  resetInputModes = (id: string): Promise<void> => this.parts.input.resetInputModes(id)
  reportFocusLost = (id: string): Promise<void> => this.parts.input.reportFocusLost(id)

  async sendSignal(id: string, signal: string): Promise<PtySignalDelivery> {
    const result = await this.client.request<{ applied?: boolean | null } | undefined>('signal', {
      sessionId: id,
      signal
    })
    return typeof result?.applied === 'boolean' ? result.applied : null
  }

  async requestRepaint(id: string): Promise<void> {
    if (this.protocolVersion >= REPAINT_REQUEST_PROTOCOL_VERSION) {
      await this.client.request('requestRepaint', { sessionId: id })
    }
  }

  setLaunchNote(id: string, change: DaemonLaunchNoteChange): void {
    // Why fire and forget: an older daemon rejects the request and keeps no note, so restore declines.
    void this.client.request('setLaunchNote', { sessionId: id, change }).catch(() => undefined)
  }

  async closeStartupQueryAuthority(id: string): Promise<number> {
    if (!supportsPtyStartupIngress(this.protocolVersion)) {
      return 0
    }
    const result = await this.client.request<{ appliedSeq: number }>('closeStartupQueryAuthority', {
      sessionId: id
    })
    return result.appliedSeq
  }

  // Holding output back
  pauseProducer = (id: string): void => this.parts.producers.pause(id)
  resumeProducer = (id: string): void => this.parts.producers.resume(id)
  // Backgrounding is a delivery hint for daemon keep-tail thinning.
  setPtyBackgrounded = (id: string, background: boolean): void =>
    this.parts.producers.setBackgrounded(id, background)
  acknowledgeDataEvent(_id: string, _charCount: number): void {}

  // What is on a terminal's screen, and what runs in it
  getBufferSnapshot = (id: string, opts?: PtyProviderBufferSnapshotOptions) =>
    this.parts.snapshots.getBufferSnapshot(id, opts)
  getImages = (id: string, paintedSeq?: number) => this.parts.snapshots.getImages(id, paintedSeq)
  hasChildProcesses = (id: string): Promise<boolean> => this.parts.inspection.hasChildProcesses(id)
  inspectProcess = (id: string, options?: PtyProcessInspectionOptions) =>
    this.parts.inspection.inspectProcess(id, options)
  getForegroundProcess = (id: string): Promise<string | null> =>
    this.parts.inspection.getForegroundProcess(id)
  confirmForegroundProcess = (id: string): Promise<string | null> =>
    this.parts.inspection.confirmForegroundProcess(id)
  confirmShellForeground = (id: string): Promise<boolean> =>
    this.parts.inspection.confirmShellForeground(id)
  confirmMouseTrackingStale = (id: string): Promise<boolean> =>
    this.parts.inspection.confirmMouseTrackingStale(id)

  // Which terminals there are
  hasPty = (id: string): boolean => this.parts.sessions.active.has(id)
  getActiveSessionIds = (): string[] => [...this.parts.sessions.active]
  probePtyLiveness = (id: string): Promise<boolean | null> => this.parts.probes.probePtyLiveness(id)
  listsSession = (id: string): Promise<boolean | null> => this.parts.probes.listsSession(id)
  getAppliedSize = (id: string) => this.parts.probes.getAppliedSize(id)
  hasProvenWslPty = (id: string, expectedIncarnationId?: string): boolean =>
    this.parts.inventory.hasProvenWslPty(id, expectedIncarnationId)
  listProcesses: Parts['inventory']['listProcesses'] = (opts) =>
    this.parts.inventory.listProcesses(opts)
  // Manage Sessions needs details omitted from the generic listProcesses contract.
  listSessions = () => this.parts.inventory.listSessions()
  listSessionsAndRelays: Parts['inventory']['listSessionsAndRelays'] = (options) =>
    this.parts.inventory.listSessionsAndRelays(options)

  async getCwd(id: string): Promise<string> {
    try {
      const result = await this.client.request<{ cwd: string | null }>('getCwd', {
        sessionId: id
      })
      return result.cwd ?? ''
    } catch {
      return ''
    }
  }

  async getInitialCwd(id: string): Promise<string> {
    return this.parts.sessions.initialCwds.get(id) ?? ''
  }

  // What can be restored
  getHistoryManager = (): HistoryManager | null => this.parts.historyManager
  /** Use the same saved-history probe as spawn. */
  hasRestorableHistory = (id: string): boolean =>
    this.parts.historyReader?.hasRestorableHistory(id) ?? false
  ackColdRestore = (sessionId: string): void => this.parts.coldRestores.forget(sessionId)

  async serialize(ids: string[]): Promise<string> {
    const sessions: Record<string, { initialCwd?: string }> = {}
    for (const id of ids) {
      sessions[id] = { initialCwd: this.parts.sessions.initialCwds.get(id) }
    }
    return JSON.stringify(sessions)
  }

  async revive(_state: string): Promise<void> {}
  onReplay =
    (_cb: (payload: { id: string; data: string }) => void): (() => void) =>
    () => {}

  // The daemon itself
  setColorQueryReplyColors = (colors: TerminalOscColorQueryReplyColors): void =>
    this.parts.connection.setColorQueryReplyColors(colors)
  syncDeviceThemes = (deviceId?: string): void => this.parts.connection.syncDeviceThemes(deviceId)
  terminalLimit = (update?: TerminalLimitUpdate) => this.parts.queries.terminalLimit(update)
  getAsyncIoHealth = () => this.parts.queries.getAsyncIoHealth()
  getFullDiskAccessStatus = () => this.parts.queries.getFullDiskAccessStatus()
  assertRestartHealth = (launchNonce: string): Promise<void> =>
    this.parts.queries.assertRestartHealth(launchNonce)
  getAutomaticWorkStatus = () => this.parts.queries.getAutomaticWorkStatus()
  resumeAutomaticWork = (daemonNonce: string) => this.parts.queries.resumeAutomaticWork(daemonNonce)
  /** Starts re-checking a daemon kept at launch: a stale one is replaced once it drains. */
  watchStaleBundleDaemon = (): void => this.parts.replacement.watchStaleBundleDaemon()

  replaceIdleDaemonForFreshSpawns = (): Promise<boolean> =>
    this.parts.replacement.replaceIdleDaemonForFreshSpawns()

  async getDefaultShell(): Promise<string> {
    if (process.platform === 'win32') {
      return process.env.COMSPEC || 'powershell.exe'
    }
    return process.env.SHELL || '/bin/zsh'
  }

  async getProfiles(): Promise<{ name: string; path: string }[]> {
    if (process.platform === 'win32') {
      return [
        { name: 'PowerShell', path: 'powershell.exe' },
        { name: 'Command Prompt', path: 'cmd.exe' }
      ]
    }
    const shells = ['/bin/zsh', '/bin/bash', '/bin/sh']
    return shells.filter((s) => existsSync(s)).map((s) => ({ name: basename(s), path: s }))
  }

  // Letting go of the daemon
  async establishLifecycleLease(): Promise<void> {
    if (this.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      return
    }
    // An authenticated pair cancels adoption timeout and lets even an unused adapter retire its empty daemon.
    await this.client.ensureConnected()
    this.parts.audit.recordAuthenticatedIdentity()
  }

  isPermanentlyClosed = (): boolean => this.parts.closure.permanentlyClosed
  requestIdleRetirement: Parts['retirement']['requestIdleRetirement'] = (...args) =>
    this.parts.retirement.requestIdleRetirement(...args)
  isIdleRetirementAdmissionClosed = (): boolean =>
    this.parts.retirement.isIdleRetirementAdmissionClosed()
  hasRetiredForIdle = (): boolean => this.parts.retirement.hasRetiredForIdle()
  releaseIdleRetirementFence = (): void => this.parts.retirement.releaseIdleRetirementFence()
  dispose = (disconnectClient = true): void => this.parts.teardown.dispose(disconnectClient)
  disconnectOnly = (): Promise<void> => this.parts.teardown.disconnectOnly()

  /** Detach PTY listeners and timers while keeping the authenticated client alive for chat relays. */
  detachForRetainedRelays = (): DaemonClient => (this.dispose(false), this.client)

  // Restart leaves history recoverable while permanently closing this adapter's spawn path.
  retireForRestart(): void {
    this.dispose(false)
    this.parts.closure.clientDisconnected = true
    this.client.disconnect()
  }
}
