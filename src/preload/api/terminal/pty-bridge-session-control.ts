import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import type { EarlyAttachOutput } from '#shared/terminal/pty/lifecycle/early-attach-output'
import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import type { PtyMainBufferSnapshot } from '#shared/terminal/replay/pty-main-buffer-snapshot'
import type { TerminalColdRestore } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeTerminalAttention } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { PaintedRestorePane } from '#shared/terminal/replay/painted-restore-ack'
import type {
  PtyFencedTerminationRequest,
  PtyFencedTerminationOutcome
} from '#shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { ResourceViewAdmission } from '#shared/diagnostics/resource-view-admission'
import type { SpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { ipcRenderer } from 'electron'
import {
  subscribeToPty,
  endInput,
  sendPty,
  invokePty,
  getPtyDataListenerCount,
  learnInputShell,
  writePty,
  ptyReconnectApi
} from './pty-direct-port-bridge'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { StartupCommandDelivery } from '#shared/agent-launch/startup/codex-startup-delivery'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import type {
  TerminalLeafMoveRequest,
  TerminalLeafMoveResult
} from '#shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type {
  SavedResumeDecision,
  TerminalLaunchResult,
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  PtyListedSession,
  PtySessionListScope
} from '#shared/terminal/pty/lifecycle/pty-listed-session'
import type {
  PtyRendererDeliveryHealthReply,
  PtyRendererDeliveryStateReport
} from '#shared/terminal/pty/diagnostics/pty-renderer-delivery-health'
import type { TerminalViewAttributes } from '#shared/terminal/protocol/queries/terminal-view-attributes'
import type { PtyMainDeliveryDiagnostics } from '#shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import type {
  AgentKind,
  LaunchSource,
  RequestKind
} from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { PreloadApi } from '../../api-types'
import type { PtyApi } from './pty-api'
import type {
  PaneAttachReply,
  PaneAttachRequest
} from '#shared/terminal/pty/lifecycle/pane-attach-reply'
import type { TerminalPanePlacement } from '#shared/workspace-layout/terminal-topology/terminal-pane-placement'
import type { AgentPaneLaunchRequest } from '#shared/agent-launch/contracts/agent-pane-launch-request'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'

export const ptySessionControlApi = {
  spawn: (opts: {
    cols: number
    rows: number
    cell?: PtyCellSize
    cwd?: string
    env?: Record<string, string>
    envToDelete?: string[]
    command?: string
    commandDelivery?: 'renderer' | 'provider'
    launchConfig?: SleepingAgentLaunchConfig
    resumeProviderSession?: AgentProviderSessionMetadata
    resumeOrigin?: 'saved'
    launchToken?: string
    launchAgent?: TuiAgent
    trustWorktreeId?: string
    startupCommandDelivery?: StartupCommandDelivery
    connectionId?: string | null
    worktreeId?: string
    sessionId?: string
    shellOverride?: string
    projectRuntime?: ProjectExecutionRuntimeResolution
    terminalKittyKeyboardProtocol?: boolean
    terminalColorQueryReplies?: { foreground?: string; background?: string }
    initiallyHidden?: boolean
    tabId?: string
    leafId?: string
    replacesPtyId?: string
    placement?: TerminalPanePlacement
    spawnIntent?: SpawnIntent
    wslPassiveRestore?: true
    agentLaunch?: AgentPaneLaunchRequest
    launchSessionOptions?: Record<string, SessionOptionValue>
    telemetry?: { agent_kind: AgentKind; launch_source: LaunchSource; request_kind: RequestKind }
  }): Promise<{
    id: string
    incarnationId?: string
    appliedCell?: PtyCellSize
    launchConfig?: SleepingAgentLaunchConfig
    launchAgent?: TuiAgent
    snapshot?: string
    snapshotCols?: number
    snapshotRows?: number
    snapshotPrefixAnsi?: string
    snapshotFrameAnsi?: string
    snapshotFrameRestoreAnsi?: string
    snapshotKittyKeyboardFlags?: number
    snapshotTerminalOwner?: 'shell'
    snapshotSeq?: number
    earlyOutput?: EarlyAttachOutput
    isReattach?: boolean
    isAlternateScreen?: boolean
    replay?: string
    sessionExpired?: boolean
    coldRestore?: TerminalColdRestore
    startupCwdFallback?: { kind: 'worktree'; cwd: string }
    agentResumeUnavailable?: true
    agentResumeRefused?: 'chat-home' | 'chat-writing' | 'unverifiable'
    savedResumeDecision?: SavedResumeDecision
    refusedResume?: TerminalLaunchResult['refusedResume']
    launchToken?: string
    resumeProviderSession?: TerminalLaunchResult['resumeProviderSession']
    antigravityAccountNotice?: TerminalLaunchResult['antigravityAccountNotice']
    shellReadyArmed?: boolean
    effectiveShellOverride?: string
  }> => learnInputShell(ipcRenderer.invoke('pty:spawn', opts), opts.replacesPtyId),
  attachPane: (
    request: PaneAttachRequest
  ): Promise<PaneAttachReply<Awaited<ReturnType<PtyApi['spawn']>>>> =>
    learnInputShell(ipcRenderer.invoke('pty:attachPane', request)),
  write: (id: string, data: string, inputKind: TerminalInputKind): void => {
    writePty({ id, data, inputKind })
  },
  noteUserInput: (): void => sendPty('pty:noteUserInput'),
  writeAccepted: (
    id: string,
    data: string,
    inputKind: TerminalInputKind,
    options?: { requireWriteSettlement?: true; requireStartupDialog?: string }
  ): Promise<boolean> => invokePty('pty:writeAccepted', { id, data, inputKind, ...options }),
  evaluateDraftHook: (
    id: string,
    data: string,
    inputKind: TerminalInputKind,
    enter: boolean
  ): Promise<{ allowed: true; text: string; enter: boolean } | { allowed: false }> =>
    invokePty('pty:evaluateDraftHook', { id, data, inputKind, enter }),
  onWriteUnavailable: (
    callback: (payload: { id: string; inputClosed?: true }) => void
  ): (() => void) => {
    return subscribeToPty('pty:writeUnavailable', callback)
  },
  resize: (id: string, cols: number, rows: number, cell?: PtyCellSize): void => {
    sendPty('pty:resize', { id, cols, rows, cell })
  },
  claimViewport: (id: string, cols: number, rows: number): void => {
    sendPty('pty:claimViewport', { id, cols, rows })
  },
  getTerminalAttention: (ids: string[]): Promise<Record<string, RuntimeTerminalAttention>> =>
    ipcRenderer.invoke('pty:getTerminalAttention', ids),
  reportGeometry: (id: string, cols: number, rows: number): void => {
    sendPty('pty:reportGeometry', { id, cols, rows })
  },
  signal: (id: string, signal: string): void => {
    sendPty('pty:signal', { id, signal })
  },
  clearBuffer: (id: string): void => {
    sendPty('pty:clearBuffer', { id })
  },
  resetInputModes: (id: string): void => {
    sendPty('pty:resetInputModes', { id })
  },
  ackColdRestore: (id: string, pane?: PaintedRestorePane): void => {
    sendPty('pty:ackColdRestore', pane ? { id, pane } : { id })
  },
  ackHiddenOutputRestoreApplied: (id: string, hiddenDropEpisode?: number): void => {
    sendPty('pty:hiddenOutputRestoreApplied', { id, hiddenDropEpisode })
  },
  ackData: (id: string, charCount: number, processedChars?: number): void => {
    sendPty('pty:ackData', {
      id,
      charCount,
      ...(typeof processedChars === 'number' ? { processedChars } : {})
    })
  },
  onDeliveryResyncRequest: (callback: (payload: { requestId: number }) => void): (() => void) => {
    return subscribeToPty('pty:requestDeliveryResync', callback)
  },
  respondDeliveryResync: (payload: {
    requestId: number
    processedCharsByPty: Record<string, number>
  }): void => {
    sendPty('pty:deliveryResyncResponse', payload)
  },
  reportRendererDeliveryState: (
    report: PtyRendererDeliveryStateReport
  ): Promise<PtyRendererDeliveryHealthReply> =>
    invokePty('pty:reportRendererDeliveryState', report),
  getPtyDataListenerCount,
  ...ptyReconnectApi,
  rendererDispatcherReady: (): void => {
    sendPty('pty:rendererDispatcherReady')
  },
  setActiveRendererPty: (id: string, active: boolean): void => {
    sendPty('pty:setActiveRendererPty', { id, active })
  },
  setRendererPtyVisible: (id: string, visible: boolean): void => {
    sendPty('pty:setRendererPtyVisible', { id, visible })
  },
  prioritizeRestore: (id: string): void => {
    sendPty('pty:prioritizeRestore', id)
  },
  setHiddenRendererPty: (
    id: string,
    hidden: boolean,
    retainGraphics?: boolean,
    retainTail?: boolean
  ): void => {
    sendPty('pty:setHiddenRendererPty', { id, hidden, retainGraphics, retainTail })
  },
  setPtyDeliveryInterest: (id: string, interested: boolean): void => {
    sendPty('pty:setPtyDeliveryInterest', { id, interested })
  },
  publishTerminalViewAttributes: (attributes: TerminalViewAttributes): void => {
    ipcRenderer.send('pty:terminalViewAttributes', attributes)
  },
  killFenced: (request: PtyFencedTerminationRequest): Promise<PtyFencedTerminationOutcome> =>
    endInput(request.id, invokePty<PtyFencedTerminationOutcome>('pty:killFenced', request)),
  kill: (id: string, opts?: { keepHistory?: boolean; replaced?: boolean }): Promise<void | false> =>
    endInput(
      id,
      invokePty<void | false>('pty:kill', {
        id,
        keepHistory: opts?.keepHistory ?? false,
        replaced: opts?.replaced ?? false
      })
    ),
  sleepAdmitted: (
    id: string,
    paneKey: string
  ): Promise<{ admitted: boolean; terminalHandle: string | null }> =>
    invokePty('pty:sleepAdmitted', { id, paneKey }),
  listSessions: (
    scope?: PtySessionListScope,
    admission?: ResourceViewAdmission
  ): Promise<PtyListedSession[]> => ipcRenderer.invoke('pty:listSessions', scope, admission),
  getAuthoritativeBufferSnapshotCapabilities: (
    ids: string[]
  ): Promise<{ id: string; authoritative: boolean | null }[]> =>
    ipcRenderer.invoke('pty:getAuthoritativeBufferSnapshotCapabilities', { ids }),
  getGoneSessionIds: (ids: string[]): Promise<string[]> =>
    ipcRenderer.invoke('pty:getGoneSessionIds', { ids }),
  hasPty: (id: string): Promise<boolean | null> => ipcRenderer.invoke('pty:hasPty', { id }),
  moveLeafToNewTab: (request: TerminalLeafMoveRequest): Promise<TerminalLeafMoveResult> =>
    ipcRenderer.invoke('pty:moveLeafToNewTab', request),
  getMainBufferSnapshot: (
    id: string,
    opts?: { scrollbackRows?: number }
  ): Promise<PtyMainBufferSnapshot | null> =>
    ipcRenderer.invoke('pty:getMainBufferSnapshot', { id, opts }),
  getPlaceholderImages: (
    id: string,
    imageIds: number[],
    screen: TerminalBufferKind,
    paintedSeq?: number
  ): Promise<string[]> =>
    ipcRenderer.invoke('pty:getPlaceholderImages', { id, imageIds, screen, paintedSeq }),
  getRendererDeliveryDebugSnapshot: (): Promise<{
    pendingPtyCount: number
    pendingChars: number
    maxPendingCharsByPty: number
    rendererInFlightPtyCount: number
    rendererInFlightChars: number
    maxRendererInFlightCharsByPty: number
    activeRendererPtyCount: number
    flushScheduled: boolean
    peakPendingChars: number
    peakMaxPendingCharsByPty: number
    peakRendererInFlightChars: number
    peakMaxRendererInFlightCharsByPty: number
    ackGatedFlushSkipCount: number
    hiddenDeliveryGatedPtyCount: number
    hiddenDeliveryGatedVisiblePtyCount: number
    hiddenDeliveryGatedActivePtyCount: number
    deliveryInterestPtyCount: number
    hiddenDeliveryDroppedChars: number
    hiddenDeliveryDroppedChunks: number
    pendingDroppedChars: number
    diagnostics: PtyMainDeliveryDiagnostics
    rendererLifecycleResetCount: number
    lastLifecycleResetClearedChars: number
    rendererPtyDispatcherReady: boolean
    rendererDispatcherReadyForcedCount: number
  }> => ipcRenderer.invoke('pty:getRendererDeliveryDebugSnapshot'),
  resetRendererDeliveryDebug: (): Promise<void> =>
    ipcRenderer.invoke('pty:resetRendererDeliveryDebug'),
  hasChildProcesses: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('pty:hasChildProcesses', { id }),
  getForegroundProcess: (id: string): Promise<string | null> =>
    ipcRenderer.invoke('pty:getForegroundProcess', { id })
} satisfies Partial<PreloadApi['pty']>
