import type { BrowserWindow, WebContents } from 'electron'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type { PtyModelRestoreReason } from '../../../shared/terminal/replay/pty-model-restore-marker'
import type {
  PtyDeliveryWriteOff,
  PtyRendererDeliveryStateReport
} from '../../../shared/terminal/pty/diagnostics/pty-renderer-delivery-health'
import type { PtyRendererDeliveryDebugSnapshot } from './delivery/debug'
import { PtyProducerFlowController } from './delivery/pty-producer-flow-control'
import { PtyPendingDataDrainQueue } from './delivery/pty-pending-data-drain-queue'
import type { RetainedHiddenPtyTail } from './delivery/pty-hidden-delivery-tail'
import type { PendingPtyData } from './delivery/pty-pending-data-drain-contract'
import { activeRendererPtys } from './delivery/visibility-state'
import {
  isHiddenPtyDeliveryGateEnabled,
  shouldDropHiddenRendererPtyData
} from './delivery/pty-hidden-delivery-gate'
import type { CodexHomePtySpawnedLifecycleArgs, PrepareCodexSessionResume } from './host-env/types'
import { tryGetProviderForPty } from './provider/registry'
import {
  PtyWindowHolderRegistry,
  type MovePtyToWindowOptions,
  type PtyWindowDeliverySlot
} from './delivery/pty-window-holder'
import type { PtyWritePayload } from './ipc/write-input'

export type PtyDataPayload = {
  id: string
  data: string
  seq?: number
  rawLength?: number
  transformed?: boolean
  background?: boolean
  droppedOutput?: boolean
  /** The stream is inside an escape (or at an unknown point) where `data` begins, so it cannot resume a stream after a gap. */
  midEscape?: true | 'unknown'
}

export type RendererPtyDeliveryAccounting = {
  sentChars: number
  ackedChars: number
  lastSendAtMs: number
  lastAckAtMs: number | null
}

export type SerializeResult = {
  data: string
  cols: number
  rows: number
  seq?: number
  lastTitle?: string
  kittyKeyboardFlags?: number
} | null

export type PtyIpcSessionOptions = {
  prepareCodexSessionResume?: PrepareCodexSessionResume
  awaitLocalPtyStartup?: () => Promise<void>
  awaitLocalPtyProviderStartup?: () => Promise<void>
  // Recovery reload must preserve live in-process PTYs until restore re-adopts them (#5787).
  isRecoveryReloadInFlight?: (webContentsId: number) => boolean
  onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void
  onPtyExit?: (id: string, exitSequence: number) => void
  /** The OS appearance, for a 'system' theme; absent on a host with no display. */
  systemPrefersDark?: () => boolean
}

export type PtyRendererDelivery = Pick<
  BrowserWindow,
  'isDestroyed' | 'isFocused' | 'isVisible' | 'isMinimized'
> & {
  webContents: Pick<WebContents, 'id' | 'isDestroyed' | 'send' | 'on' | 'removeListener'>
}

export type PtyIpcSession = {
  ptyWindowHolders: PtyWindowHolderRegistry
  runtime?: OrcaRuntimeService
  store?: Store
  getSettings?: () => GlobalSettings
  options?: PtyIpcSessionOptions
  pendingData: PtyPendingDataDrainQueue
  rendererExitingPtyIds: Set<string>
  rendererCreditBeforeExitByPty: Map<string, boolean>
  rendererDeliveryRestoreNeededPtys: Set<string>
  pendingOverflowMarkedPtys: Set<string>
  trustedTerminalHandleEnv: Set<string>
  flushTimer: ReturnType<typeof setTimeout> | null
  pendingDataFlushActive: boolean
  pendingDataCreditReleasedDuringFlush: boolean
  rendererInFlightTotalChars: number
  pendingDroppedChars: number
  deliveryResyncRequestSerial: number
  lastAckReceivedAtMs: number | null
  peakPendingChars: number
  peakMaxPendingCharsByPty: number
  peakRendererInFlightChars: number
  peakMaxRendererInFlightCharsByPty: number
  ackGatedFlushSkipCount: number
  rendererLifecycleResetCount: number
  lastLifecycleResetClearedChars: number
  rendererDispatcherReadyForcedCount: number
  lastHiddenDropContradictionWarnAtMs: number
  pendingDataDropWarnedPtys: Set<string>
  producerFlowControl: PtyProducerFlowController
  backgroundedDeliverySyncByPty: Map<string, boolean>
  pendingHeldInputWriteByPty: Map<string, Promise<void>>
  syntheticKillExitPtyIds: Map<
    string,
    { cleanupTimer: NodeJS.Timeout; incarnationId: string | undefined }
  >
  retiredRejectedPtyIds: Map<string, NodeJS.Timeout>
  pendingSerializeRequests: Map<
    string,
    {
      resolve: (result: SerializeResult) => void
      timeout: NodeJS.Timeout
      expectedWebContents: PtyRendererDelivery['webContents']
    }
  >
  canSendPtyDataToRenderer: (
    id: string,
    options?: { interactive?: boolean },
    slot?: PtyWindowDeliverySlot | null
  ) => boolean
  schedulePendingDataFlush: (delayMs: number) => void
  flushPendingData: () => void
  sendPtyDataToRenderer: (
    id: string,
    payload: PtyDataPayload,
    slot?: PtyWindowDeliverySlot | null
  ) => boolean
  sendModelRestoreNeededMarker: (
    id: string,
    reason: PtyModelRestoreReason,
    markerSeq: number | undefined
  ) => boolean
  updateProducerFlowControl: (id: string) => void
  applyCumulativeAck: (
    id: string,
    processedChars: number,
    slot?: PtyWindowDeliverySlot | null
  ) => number
  readCurrentPtyRendererDeliveryDebugSnapshot: () => PtyRendererDeliveryDebugSnapshot
  clearDeliveryResyncProbe: (slot?: PtyWindowDeliverySlot | null) => void
  clearPendingPtyData: () => void
  deletePendingPtyData: (id: string) => void
  setPendingPtyData: (id: string, pending: PendingPtyData) => void
  clearDispatcherReadyWatchdog: (slot?: PtyWindowDeliverySlot | null) => void
  armDispatcherReadyWatchdog: (slot: PtyWindowDeliverySlot) => void
  acceptPtyDataForRenderer: (
    payload: {
      id: string
      data: string
      sequenceChars?: number
      transformed?: boolean
    },
    outputSeq: number | undefined
  ) => void
  sendPtyExitToRenderer: (payload: { id: string; code: number; incarnationId?: string }) => void
  sendPtySpawnedToRenderer: (id: string) => void
  requestSerializedBuffer: (
    ptyId: string,
    opts?: { scrollbackRows?: number }
  ) => Promise<SerializeResult>
  shutdownProviderAndDetectExit: (
    provider: IPtyProvider,
    id: string,
    opts: { immediate?: boolean; keepHistory?: boolean; deadlineMs?: number }
  ) => Promise<boolean>
  rememberSyntheticKillExit: (id: string, incarnationId?: string) => void
  rememberRetiredRejectedPty: (id: string) => void
  consumeSyntheticKillExit: (id: string, incarnationId?: string) => boolean
  syncPtyBackgroundedDelivery: (id: string, caller: string) => void
  resyncBackgroundedDeliveriesAfterGateReset: () => void
  transitionHiddenRendererPtyDeliveryState: (
    id: string,
    hidden: boolean
  ) => {
    droppable: boolean
    droppedWhileHidden: boolean
    hiddenDropEpisode?: number
    restoreMarkerWithheld?: true
    hiddenTail?: RetainedHiddenPtyTail
    policyChanged: boolean
  }
  transitionSpawnHiddenRendererPtyDeliveryState: (id: string, hidden: boolean) => void
  rendererPtyIsKnownHidden: (id: string) => boolean
  schedulePendingDataAfterCreditReport: (creditedAny: boolean) => void
  writeOffLostRendererDelivery: (
    slot: PtyWindowDeliverySlot,
    report: PtyRendererDeliveryStateReport
  ) => PtyDeliveryWriteOff[]
  getRendererInFlightCharsForPty: (id: string, slot?: PtyWindowDeliverySlot | null) => number
  movePtyToWindow: (
    ptyId: string,
    targetWindow: PtyRendererDelivery | null,
    options?: MovePtyToWindowOptions
  ) => boolean
  setDefaultWindow: (window: PtyRendererDelivery | null | undefined) => PtyWindowDeliverySlot | null
  writePtyInput: (args: PtyWritePayload) => boolean | Promise<boolean>
}

const unsetSessionFn = (): never => {
  throw new Error('pty ipc session function used before wiring')
}

export function createPtyIpcSession(args: {
  mainWindow?: PtyRendererDelivery
  runtime?: OrcaRuntimeService
  store?: Store
  getSettings?: () => GlobalSettings
  options?: PtyIpcSessionOptions
}): PtyIpcSession {
  const session: PtyIpcSession = {
    ptyWindowHolders: new PtyWindowHolderRegistry(args.mainWindow),
    runtime: args.runtime,
    store: args.store,
    getSettings: args.getSettings,
    options: args.options,
    pendingData: undefined as unknown as PtyPendingDataDrainQueue,
    rendererExitingPtyIds: new Set(),
    rendererCreditBeforeExitByPty: new Map(),
    rendererDeliveryRestoreNeededPtys: new Set(),
    pendingOverflowMarkedPtys: new Set(),
    trustedTerminalHandleEnv: new Set(),
    flushTimer: null,
    pendingDataFlushActive: false,
    pendingDataCreditReleasedDuringFlush: false,
    rendererInFlightTotalChars: 0,
    pendingDroppedChars: 0,
    deliveryResyncRequestSerial: 0,
    lastAckReceivedAtMs: null,
    peakPendingChars: 0,
    peakMaxPendingCharsByPty: 0,
    peakRendererInFlightChars: 0,
    peakMaxRendererInFlightCharsByPty: 0,
    ackGatedFlushSkipCount: 0,
    rendererLifecycleResetCount: 0,
    lastLifecycleResetClearedChars: 0,
    rendererDispatcherReadyForcedCount: 0,
    lastHiddenDropContradictionWarnAtMs: 0,
    pendingDataDropWarnedPtys: new Set(),
    producerFlowControl: new PtyProducerFlowController({
      pauseProducer: (id) => tryGetProviderForPty(id)?.pauseProducer?.(id),
      resumeProducer: (id) => tryGetProviderForPty(id)?.resumeProducer?.(id)
    }),
    backgroundedDeliverySyncByPty: new Map(),
    pendingHeldInputWriteByPty: new Map(),
    syntheticKillExitPtyIds: new Map(),
    retiredRejectedPtyIds: new Map(),
    pendingSerializeRequests: new Map(),
    canSendPtyDataToRenderer: unsetSessionFn,
    schedulePendingDataFlush: unsetSessionFn,
    flushPendingData: unsetSessionFn,
    sendPtyDataToRenderer: unsetSessionFn,
    sendModelRestoreNeededMarker: unsetSessionFn,
    updateProducerFlowControl: unsetSessionFn,
    applyCumulativeAck: unsetSessionFn,
    readCurrentPtyRendererDeliveryDebugSnapshot: unsetSessionFn,
    clearDeliveryResyncProbe: unsetSessionFn,
    clearPendingPtyData: unsetSessionFn,
    deletePendingPtyData: unsetSessionFn,
    setPendingPtyData: unsetSessionFn,
    clearDispatcherReadyWatchdog: unsetSessionFn,
    armDispatcherReadyWatchdog: unsetSessionFn,
    acceptPtyDataForRenderer: unsetSessionFn,
    sendPtyExitToRenderer: unsetSessionFn,
    sendPtySpawnedToRenderer: unsetSessionFn,
    requestSerializedBuffer: unsetSessionFn,
    shutdownProviderAndDetectExit: unsetSessionFn,
    rememberSyntheticKillExit: unsetSessionFn,
    rememberRetiredRejectedPty: unsetSessionFn,
    consumeSyntheticKillExit: unsetSessionFn,
    syncPtyBackgroundedDelivery: unsetSessionFn,
    resyncBackgroundedDeliveriesAfterGateReset: unsetSessionFn,
    transitionHiddenRendererPtyDeliveryState: unsetSessionFn,
    transitionSpawnHiddenRendererPtyDeliveryState: unsetSessionFn,
    rendererPtyIsKnownHidden: unsetSessionFn,
    schedulePendingDataAfterCreditReport: unsetSessionFn,
    writeOffLostRendererDelivery: unsetSessionFn,
    getRendererInFlightCharsForPty: unsetSessionFn,
    movePtyToWindow: unsetSessionFn,
    setDefaultWindow: unsetSessionFn,
    writePtyInput: unsetSessionFn
  }

  session.pendingData = new PtyPendingDataDrainQueue(
    (id) => {
      const runnableLane = activeRendererPtys.has(id) ? 'active' : 'background'
      // Hidden delivery can retire even when renderer credit is exhausted.
      if (shouldDropHiddenRendererPtyData(id, session.getSettings?.())) {
        return runnableLane
      }
      const slot = session.ptyWindowHolders.resolveLiveSlot(id)
      if (
        !slot ||
        !slot.dispatcherReady ||
        !session.canSendPtyDataToRenderer(id, { interactive: activeRendererPtys.has(id) }, slot)
      ) {
        return 'blocked'
      }
      return runnableLane
    },
    () => isHiddenPtyDeliveryGateEnabled(session.getSettings?.())
  )

  return session
}
