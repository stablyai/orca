import { forgetHostSleptTerminal, isHostSleptTerminal } from './attachment/host-slept-terminals'
import type { TerminalOutputCadence } from '../../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { webTerminalPlacementParentTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import { pairedAgentLaunchInputs } from '@/lib/agent-session/launch/routing/paired-agent-launch-inputs'
import {
  agentSessionCreateCapabilities,
  agentSessionCreateRequest,
  createAgentSessionTrustWorktreeOptions
} from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-create-request'
import { beginAgentStartupDeliveryAttempt } from '@/lib/agent-session/launch/startup/agent-startup-delayed-delivery'
import {
  planHostedAgentPrompt,
  hostedAgentPromptHostFacts,
  hostedAgentPromptDelivery,
  hostedAgentPromptRequest
} from '@/lib/agent-session/launch/prompt/launch-agent-startup-prompt-plan'
import { deliverCreatedWebRuntimeAgentSessionPrompt } from '@/runtime/hosted-terminals/creation/web-runtime-created-agent-prompt-delivery'
import { parseTerminalAttachmentLaunchResult } from '../../../../../../shared/terminal/pty/lifecycle/terminal-attachment-launch-result'
import { REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE } from './remote-runtime-pty-shell'
import { terminalLaunchFacts } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { readTerminalSpawnDeferral } from '../../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { remoteRestoreCapabilityParams } from '../../../../runtime/hosted-terminals/restoration/remote-restore-spawn-intent'
import { createAgentSessionLaunchOptions } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-launch-options'
import {
  agentProviderSessionForHostEnsure,
  restoreSourcePaneOptions
} from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-ensure-provider-session'
import { createRemoteRuntimeDisconnectedInputGrace } from './input/remote-runtime-disconnected-input-grace'
import {
  createRemoteRuntimeRecoveryInputHold,
  type RemoteRuntimeInputEndpoint,
  type RestoredInputExpectation
} from './input/remote-runtime-recovery-input-hold'
import {
  createRemoteRuntimeInputJournal,
  type RemoteRuntimeInputSegment
} from './input/remote-runtime-input-journal'
import type { AcceptedInputOptions } from '../input/pty-preconnect-input-buffer'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import { isSshSignInPendingTerminalError } from '../../errors/terminal-ssh-sign-in-error'
import { terminalCreateThemeParams } from '../../appearance/terminal-view-attributes-publisher'
/* eslint-disable max-lines -- Why: remote PTY transport keeps lifecycle, JSON fallback, and binary stream wiring together so reconnect/destroy ordering stays testable as one behavior surface. */
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isRecoverableRemoteRuntimeConnectionError,
  isRuntimeRpcQueueOverloadError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import type {
  RuntimeCreateAgentSessionResult,
  RuntimeEnsureAgentSessionResult
} from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TabActivationIntent } from '../../../../../../shared/workspace-layout/tab-groups/tab-activation-intent'
import { hostActivationResumeHintParams } from './attachment/host-activation-resume-hint'
import { BoundTerminal } from './attachment/bound-terminal'
import { ExecutionHost, type ExecutionHostFacts } from './attachment/execution-host'
import {
  hostPaneSurfaces,
  hostTabSurfaces,
  readyHostSurface,
  retiredHostSurface,
  type RetiredHostSurface
} from './attachment/host-pane-surfaces'
import { PaneOpenings } from './attachment/pane-openings'
import {
  isMissingHostSurfaceError,
  isRecoverablePaneBindingError,
  isRemoteTerminalGoneMessage,
  isRemoteTerminalStaleMessage,
  isRetryableUnboundAttachError
} from './attachment/remote-terminal-errors'
import { ShownErrors } from './attachment/shown-errors'
import { StreamLink } from './attachment/stream-link'
import { UnconfirmedSends } from './input/unconfirmed-sends'
import { ShutdownOutput } from './output/shutdown-output'
import { snapshotReplayOptions } from './output/snapshot-replay-options'
import {
  HostHandleReplacement,
  stricterReplacementPolicy,
  type HostHandleReplacementPolicy
} from './recovery/host-handle-replacement'
import { SameHandleFlaps } from './recovery/same-handle-flaps'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeStatus
} from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalCreate } from '../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalSend } from '../../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '../../../../../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { agentResumeHostAuthorityCapability } from '../../../../runtime/hosted-terminals/creation/agent-launch/agent-resume-host-authority-capability'
import {
  isTerminalInputTooLargeWithDeferredMeasurement,
  iterateTerminalInputChunks
} from '../../../../../../shared/terminal/input/terminal-input'
import type {
  IpcPtyTransportOptions,
  PtyConnectResult,
  PtyRecoveryCause,
  PtyTransport,
  PtyTransportRecoveryState
} from '../pty-transport-types'
import { createPtyOutputProcessor } from '../output/pty-output-processor'
import { isSshSessionGoneError } from '../host-ownership/ssh-session-gone-verdict'
import {
  isPairingRefusedError,
  RuntimeRpcCallError,
  unwrapRuntimeRpcResult
} from '../../../../runtime/rpc/calls/runtime-rpc-result'
import {
  getRemoteRuntimePtyEnvironmentId,
  getRemoteRuntimeTerminalHandle
} from '../../../../runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { runtimeTerminalErrorMessage } from '../../../../runtime/hosted-terminals/streams/runtime-terminal-error-message'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { relistRelayedWslHostAfterWake } from '../../../../runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import {
  getRemoteRuntimeTerminalMultiplexer,
  prewarmRemoteRuntimeTerminalMultiplexer
} from '../../../../runtime/hosted-terminals/streams/registry/remote-runtime-terminal-multiplexer-registry'
import { REMOTE_TERMINAL_SNAPSHOT_TOO_LARGE } from '../../../../runtime/hosted-terminals/snapshots/remote-terminal-snapshot-policy'
import { restoredSnapshotPaintsPrintableContent } from '../../snapshots/restored-snapshot-coverage'
import {
  hostRecordedExitCode,
  hostRecordsTerminalExit,
  sameWhenBothKnown
} from './attachment/remote-terminal-host-exit-record'
import {
  watchHostRebindAfterExit,
  type HostRebindAfterExitWatch
} from './attachment/remote-terminal-host-rebind-after-exit'
import type { RemoteRuntimeMultiplexedTerminal } from '../../../../runtime/hosted-terminals/streams/remote-terminal-stream-contracts'
import type { RemoteRuntimeSnapshotOutcome } from '../../../../runtime/hosted-terminals/snapshots/remote-terminal-snapshot-contracts'
import {
  toRuntimeTerminalWorktreeSelector,
  toRuntimeWorktreeSelector
} from '../../../../runtime/rpc/targets/runtime-worktree-selector'
import {
  createRemoteRuntimePtyTextBatcher,
  createRemoteRuntimeViewportBatcher
} from './output/remote-runtime-pty-batching'
import { RemoteRuntimePtyRecoveryState } from './recovery/remote-runtime-pty-recovery-state'
import {
  REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS,
  REMOTE_RUNTIME_RECOVERY_DELAYS_MS
} from './recovery/remote-runtime-pty-recovery-limits'
import { registerRemoteRuntimePtyControlReadyReviver } from './recovery/remote-runtime-pty-control-ready-revivers'
import type { RemoteRuntimePtyRecoveryPhase } from './recovery/remote-runtime-pty-recovery-state'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  createAgentSessionCreateOperation,
  withAgentSessionCreateOperationId
} from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-create-operation'
import {
  replaceFitOverridePtyId,
  setFitOverride
} from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { replaceDriverPtyId, setDriverForPty } from '@/lib/pane-manager/mobile-driver-state'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../../shared/workspace-layout/terminal-surface-id'
import { listRemoteRuntimeSessionTabsAfterCurrentInFlight } from '@/runtime/web-session-tabs-sync/inventory/remote-runtime-session-tabs-inflight'
import { subscribeAcceptedWebSessionTerminalHandle } from '@/runtime/web-session-tabs-sync/terminal-handles/web-session-terminal-handle-events'
import { hostSnapshotAffirmsWorktreeContents } from '../../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { runRemoteAgentSessionLaunch } from '@/runtime/hosted-terminals/creation/agent-launch/remote-agent-session-launch'
import { useAppStore } from '@/store/index'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { recordWebAgentSessionHandoff } from '@/runtime/hosted-terminals/creation/agent-launch/web-agent-session-handoff'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import {
  bufferPtyShutdownData,
  bufferPtyShutdownReplayData
} from '../shutdown/pty-shutdown-data-suspension'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { captureRemotePanePairing } from './remote-runtime-pane-pairing'
import { refreshRuntimeEnvironmentsAfterPairingChange } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'

const REMOTE_TERMINAL_INPUT_FLUSH_MS = 8
const REMOTE_TERMINAL_VIEWPORT_FLUSH_MS = 33
const REMOTE_VIEWPORT_CLAIM_CONFIRM_WINDOW_MS = 1_000
const REMOTE_RUNTIME_MAX_PENDING_QUERY_REPLIES = 64
const HOST_SESSION_ATTACH_POLL_MS = 150
const HOST_SESSION_POLL_MAX_MS = 1_000
const HOST_SESSION_ATTACH_TIMEOUT_MS = 15_000
const TERMINAL_CREATE_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15_000, 30_000] as const

/** What a call says of who asked, for a relayed WSL host; empty for any other host. */
type RelayedCallTags = { wake?: true; personAsked?: true; background?: true }

type PersistedHostPaneResolution =
  | { kind: 'resolved'; terminal: RuntimeTerminalResolvePane }
  | { kind: 'absent' }
  | { kind: 'unavailable' }

type RemoteAgentSessionLaunchResult =
  | RuntimeEnsureAgentSessionResult
  | RuntimeCreateAgentSessionResult
  | { terminal: RuntimeTerminalCreate; disposition?: undefined }

function inputSegments(text: string): RemoteRuntimeInputSegment[] {
  return Array.from(iterateTerminalInputChunks(text), (chunk) => ({
    text: chunk,
    queryReply: false
  }))
}

/** PTY transport for a renderer pane backed by a terminal on a remote Orca runtime, over runtime RPC plus the multiplexed stream. */
export function createRemoteRuntimePtyTransport(
  runtimeEnvironmentId: string,
  opts: IpcPtyTransportOptions = {}
): PtyTransport {
  const trustOptions = createAgentSessionTrustWorktreeOptions(opts.trustWorktreeId)
  const {
    command,
    startupCommandDelivery,
    env,
    envToDelete,
    launchConfig,
    resumeProviderSession,
    resumeOrigin,
    resumeSourcePaneKey,
    launchToken,
    launchAgent,
    terminalColorQueryReplies,
    terminalKittyKeyboardProtocol,
    agentPrompt,
    agentPromptDelivery,
    agentArgsOverride,
    agentLaunchPreferences,
    worktreeId,
    executionHostId,
    tabId,
    leafId,
    activate,
    onPtyExit,
    onPtySpawn,
    onPtyRebind,
    onHostReboundExitedPty,
    onTitleChange,
    onBell,
    onAgentBecameIdle,
    onAgentBecameWorking,
    onAgentExited,
    onAgentStatus
  } = opts
  // Why the annotation: without it TypeScript rejects `bind`, which asserts that handle and pty id are set.
  const bound: BoundTerminal = new BoundTerminal(runtimeEnvironmentId)
  const openings = new PaneOpenings()
  const streamLink = new StreamLink(bound, HOST_SESSION_ATTACH_TIMEOUT_MS)
  const executionHost = new ExecutionHost(executionHostId ?? null)
  // Why: never adopts a persisted existingPtyId's environment; the worktree owner chose this transport.
  const currentRuntimeEnvironmentId = runtimeEnvironmentId
  const pairing = captureRemotePanePairing(runtimeEnvironmentId, () => transport.destroy?.())
  let desiredOutputPaused = false
  let desiredOutputCadence: TerminalOutputCadence = 'focused'
  let desiredViewport: { cols: number; rows: number } | null = null
  const shownErrors = new ShownErrors((message) => openings.callbacks.onError?.(message))
  const ownerChanged = 'terminal_pane_owner_changed'
  let resubscribeEpoch: number | null = null
  let resubscribeRequestedHandle: string | null = null
  let resubscribeRequestedReplacementPolicy: HostHandleReplacementPolicy = 'reuse'
  const handleReplacement = new HostHandleReplacement()
  let stopWaitingForPublishedHandle: (() => void) | null = null
  let stopWatchingHostRebind: (() => void) | null = null
  let publishedHandleWaitEpoch: number | null = null
  // Why: a spent auto-recovery window is the evidence that licenses reattaching the fenced handle; explicit retries must not erase it.
  let autoRecoveryWindowSpent = false
  let settleHostSessionAttachRetry: ((retry: boolean) => void) | null = null
  const sameHandleFlaps = new SameHandleFlaps()
  // Why counted: one "no PTY" answer can be a host mount race; a second in a row is a terminal to wait for.
  let noPtyRefusal: { handle: string; count: number } | null = null
  // The published surface a parked pane already tried; only different evidence is worth another check.
  let noPtyPark: {
    handle: string
    incarnationId: string | null
    sawPending: boolean
    retry: (epoch: number) => void
  } | null = null

  const recoveryInputHold = createRemoteRuntimeRecoveryInputHold({
    holdBeforeFirstConnect: true,
    // A closed pane has nobody left to tell.
    onTypingDiscardedBeforeBind: () => {
      if (!bound.destroyed) {
        opts.onTypingDiscardedBeforeBind?.()
      }
    },
    onTypingDiscardedAtReplacement: reportTypingLostToReplacement
  })
  let isFirstConnect = true
  // A reveal or key on a pane whose terminal is gone is the user's wake; recovery alone never wakes a slept one.
  let userWakeRequested = false
  let userAskedReconnect = false
  // A new open over a recovering pane may be the user's or the pane's own, so it claims neither.
  let reopened = false
  let resubscribeWokeForUse = false
  // The user asked and waits for an answer: a refusal ends the attempt rather than retry for minutes.
  let wakeStopsWhenRefused = false
  // Why the user's last try failed, or the pairing was refused; shown once the pane stops retrying.
  let stopReason: string | null = null
  // The terminal the user's wake started from, when the host slept it: only its successor gets held keys.
  let sleptWakeHandle: string | null = null
  // Why: a wake is spent once a terminal binds or recovery settles; a leftover one would wake the next sleep.
  const clearUserWake = (): void => {
    userWakeRequested = false
    userAskedReconnect = false
    reopened = false
    wakeStopsWhenRefused = false
    resubscribeWokeForUse = false
    sleptWakeHandle = null
  }
  // The attach or wake connect whose pre-bind typing settles the moment it binds, before held keys release.
  let bindExpectation: { expectation: RestoredInputExpectation; wake: boolean } | null = null
  let heldInputRelease: {
    stream: RemoteRuntimeMultiplexedTerminal
    waitingForValidation: boolean
  } | null = null
  const unconfirmedSends = new UnconfirmedSends()
  const inputJournal = createRemoteRuntimeInputJournal({
    currentStream: sequencedInputTarget,
    // Why: a refusal that never clears would drop every keystroke behind a connected-looking pane.
    onRefusalsPersist: () => notifyWriteUnavailable(),
    onHostReplaced: (droppedInput) => {
      if (unconfirmedSends.takePossiblyLost() || droppedInput) {
        reportTypingLostToReplacement()
      }
    }
  })
  const disconnectedInputGrace = createRemoteRuntimeDisconnectedInputGrace()
  let previousRecoveryPhase: RemoteRuntimePtyRecoveryPhase = 'idle'
  let unregisterControlReadyReviver: (() => void) | null = null
  // Why: the pane's retry is waiting on the user's SSH sign-in, not on a lost link.
  let awaitingSshSignIn = false
  // Keep connect pending through sign-in recovery so launch finalization receives the recovered terminal binding.
  let signInConnectWait: PromiseWithResolvers<PtyConnectResult | undefined> | null = null
  function settleSignInConnectWait(result?: PtyConnectResult): void {
    const wait = signInConnectWait
    signInConnectWait = null
    wait?.resolve(result)
  }
  function setAwaitingSshSignIn(next: boolean): void {
    if (awaitingSshSignIn !== next) {
      awaitingSshSignIn = next
      emitRecoveryState()
    }
  }
  // Why registered only while recovering: detach and destroy go idle, so a discarded transport is never retained.
  function syncControlReadyReviver(): void {
    const wantsRevival = recovery.isActive || recovery.currentPhase === 'disconnected'
    if (wantsRevival && !unregisterControlReadyReviver) {
      // Why: a backoff advances and a latched pane replays its attach, exactly as online/resume/Reconnect would.
      unregisterControlReadyReviver = registerRemoteRuntimePtyControlReadyReviver(
        runtimeEnvironmentId,
        () => {
          if (bound.destroyed) {
            return false
          }
          // Why: a ready control socket proves sign-in finished, whatever the replay meets next.
          setAwaitingSshSignIn(false)
          return recovery.retryNow() || (transport.retryRecovery?.() ?? false)
        }
      )
    } else if (!wantsRevival && unregisterControlReadyReviver) {
      unregisterControlReadyReviver()
      unregisterControlReadyReviver = null
    }
  }
  const recovery = new RemoteRuntimePtyRecoveryState(() => {
    syncControlReadyReviver()
    // Why: any recovery transition after the ack (a stale send, a close, the deadline) re-holds typing.
    streamLink.closeInput()
    const leftLatchForRetry = previousRecoveryPhase === 'disconnected' && recovery.isActive
    previousRecoveryPhase = recovery.currentPhase
    if (leftLatchForRetry || recovery.currentPhase === 'idle') {
      stopReason = null
    }
    // Why: a wake belongs to the attempt it started; a failed or parked one must not wake a later reconnect.
    if (recovery.currentPhase !== 'recovering' || recovery.awaitingExternalTrigger) {
      clearUserWake()
    }
    if (recovery.currentPhase === 'disposed') {
      clearPublishedHandleWait()
      disconnectedInputGrace.reset()
      discardPendingInput()
    }
    if (leftLatchForRetry) {
      if (discardExpiredDisconnectedInput()) {
        // Why: a retry after the grace starts fresh; keys typed during it belong to this attempt.
        disconnectedInputGrace.reset()
      } else {
        disconnectedInputGrace.carryThroughRetry()
      }
    }
    if (recovery.currentPhase === 'disconnected') {
      disconnectedInputGrace.start()
      // Why: only the wall-clock deadline is evidence the window was spent; a UI latch from a fatal
      // resubscribe must not license reattaching a fenced same handle (#12683).
      autoRecoveryWindowSpent ||= recovery.autoRecoveryDeadlineExpired
      // Why: cached pixels may remain, but no stream from the exhausted epoch may keep delivering or accepting terminal traffic.
      streamLink.fence()
      streamLink.close()
    }
    if (recovery.currentPhase === 'idle' || recovery.currentPhase === 'disposed') {
      awaitingSshSignIn = false
      // Why: a healthy recovery settled it first with the bound terminal; anything else gave up.
      settleSignInConnectWait()
    }
    if (recovery.currentPhase === 'idle') {
      noPtyRefusal = null
      noPtyPark = null
      recoveryCause = null
      autoRecoveryWindowSpent = false
      // Why before the reset: input that outlived the grace must not release into the recovered pane.
      discardExpiredDisconnectedInput()
      disconnectedInputGrace.reset()
    }
    if (
      recovery.currentPhase === 'disconnected' ||
      recovery.currentPhase === 'disposed' ||
      recovery.currentPhase === 'idle'
    ) {
      settleHostSessionAttachRetry?.(false)
    }
    emitRecoveryState()
  })
  let lastRecoveryStateKey = ''
  let recoveryCause: PtyRecoveryCause | null = null
  let pendingViewportClaim = false
  // Why: recovery holds viewport sends, so the intent must survive to the stream that releases typing.
  let recoveryDeferredViewport: 'claim' | 'resize' | null = null
  let pendingClaimInput: RemoteRuntimeInputSegment[] = []
  let pendingClaimQueryReplyCount = 0
  let terminalCreateRetryWait: {
    timer: ReturnType<typeof setTimeout>
    resolve: (continueRetrying: boolean) => void
  } | null = null
  // Why: after an unknown result, every later attempt must reconcile first so older runtimes cannot duplicate the PTY.
  let terminalCreateNeedsReconciliation = false
  // Why: once a structured outcome is ambiguous, only its stable host operation may be replayed.
  let agentSessionRequiresHostAuthorityReplay = false
  let terminalCreateUnknownOutcomeError: unknown = null
  let resolvePaneUnavailable = false
  let recoveringPaneHandle: string | null = null
  let hostExitProbeHandle: string | null = null
  let hostExitProbeRetry: ReturnType<typeof setTimeout> | undefined
  const adoptExecutionMetadata = (
    terminal: ExecutionHostFacts & { incarnationId?: string | null }
  ): void => {
    // Why first: learning the host tells listeners, who may read the incarnation.
    bound.learnIncarnation(terminal.incarnationId ?? null)
    executionHost.learn(terminal)
  }
  const viewportClaimReadyWaiters = new Set<(ready: boolean) => void>()
  const clearPendingViewportClaim = (): void => {
    pendingViewportClaim = false
    pendingClaimInput = []
    pendingClaimQueryReplyCount = 0
    for (const resolve of viewportClaimReadyWaiters) {
      resolve(false)
    }
    viewportClaimReadyWaiters.clear()
  }
  const queuePendingClaimInput = (
    text: string,
    queryReply: boolean,
    flagQueryReply = queryReply
  ): void => {
    if (queryReply && pendingClaimQueryReplyCount >= REMOTE_RUNTIME_MAX_PENDING_QUERY_REPLIES) {
      const oldestReply = pendingClaimInput.findIndex((segment) => segment.queryReply)
      if (oldestReply !== -1) {
        pendingClaimInput.splice(oldestReply, 1)
        pendingClaimQueryReplyCount -= 1
        const left = pendingClaimInput[oldestReply - 1]
        const right = pendingClaimInput[oldestReply]
        if (left && right && !left.queryReply && !right.queryReply) {
          left.text += right.text
          pendingClaimInput.splice(oldestReply, 1)
        }
      }
    }
    const tail = pendingClaimInput.at(-1)
    if (!queryReply && tail && !tail.queryReply) {
      tail.text += text
      return
    }
    pendingClaimInput.push({
      text,
      queryReply,
      ...(flagQueryReply !== queryReply ? { flagQueryReply } : {})
    })
    if (queryReply) {
      pendingClaimQueryReplyCount += 1
    }
  }
  // Why: clearing the claim flag without draining strands the queued bytes.
  const flushPendingClaimInput = (stream: RemoteRuntimeMultiplexedTerminal): void => {
    const queued = pendingClaimInput
    pendingViewportClaim = false
    pendingClaimInput = []
    pendingClaimQueryReplyCount = 0
    const boundHandle = streamLink.handle
    if (stream.acknowledgesInput() && boundHandle) {
      inputJournal.send(stream, bound.endpoint(boundHandle), queued)
    } else {
      for (const segment of queued) {
        stream.sendInput(segment.text, undefined, segment.flagQueryReply ?? segment.queryReply)
      }
    }
    for (const resolve of viewportClaimReadyWaiters) {
      resolve(true)
    }
    viewportClaimReadyWaiters.clear()
  }
  // Why: tab/leaf ids are shared by paired viewers; the instance suffix keeps one viewer's refresh off peer records.
  const clientId = `desktop:${tabId ?? 'tab'}:${leafId ?? 'leaf'}:${createBrowserUuid()}`
  let replayLaunch: ((epoch: number) => Promise<RemoteAgentSessionLaunchResult | null>) | undefined
  let savedOriginOptions: Promise<{ resumeOrigin?: 'saved' }> | undefined
  const terminalCreateMutationId = createBrowserUuid()
  // Replay one stable host operation after lost responses so reconnect cannot launch a second agent.
  const agentCreateOperation = createAgentSessionCreateOperation()
  const agentSessionLaunchOptions = createAgentSessionLaunchOptions(
    terminalKittyKeyboardProtocol,
    terminalColorQueryReplies
  )
  const outputProcessor = createPtyOutputProcessor({
    onTitleChange,
    onBell,
    onAgentBecameIdle,
    onAgentBecameWorking,
    onAgentExited,
    onAgentStatus
  })
  const shutdownOutput = new ShutdownOutput(outputProcessor, () => openings.callbacks)

  function getRecoveryState(): PtyTransportRecoveryState {
    const phase = bound.destroyed
      ? 'disposed'
      : bound.ended
        ? 'ended'
        : recovery.currentPhase === 'recovering'
          ? 'recovering'
          : recovery.currentPhase === 'backoff'
            ? 'backoff'
            : recovery.currentPhase === 'disconnected'
              ? 'disconnected'
              : bound.connecting
                ? 'connecting'
                : bound.connected && streamLink.isReady
                  ? 'connected'
                  : 'offline'
    const ownership =
      (recovery.isActive && recovery.hasOwnerRefresh) || shownErrors.has(ownerChanged)
    const awaitingSignIn =
      awaitingSshSignIn &&
      (phase === 'recovering' || phase === 'backoff' || phase === 'disconnected')
    return {
      phase,
      epoch: recovery.currentEpoch,
      attempt: recovery.attemptCount,
      ...(recoveryCause && recovery.currentPhase !== 'idle' ? { cause: recoveryCause } : {}),
      ...(recovery.awaitingExternalTrigger ? { waiting: true as const } : {}),
      ...(noPtyParkActive() ? { waitReason: 'no-pty' as const } : {}),
      ...(stopReason && phase === 'disconnected' ? { failure: stopReason } : {}),
      ...(ownership
        ? { reason: 'ownership' as const }
        : awaitingSignIn
          ? { reason: 'ssh-sign-in' as const }
          : {})
    }
  }

  function emitRecoveryState(force = false): void {
    const state = getRecoveryState()
    const key = `${state.phase}:${state.epoch}:${state.attempt}:${state.reason ?? ''}:${state.cause ?? ''}:${state.waiting ?? ''}:${state.waitReason ?? ''}:${state.failure ?? ''}`
    if (!force && key === lastRecoveryStateKey) {
      return
    }
    lastRecoveryStateKey = key
    openings.callbacks.onRecoveryStateChange?.(state)
  }

  function markRecoveryHealthy(result?: PtyConnectResult): void {
    if (signInConnectWait) {
      settleSignInConnectWait(
        bound.ptyId
          ? {
              id: bound.ptyId,
              replay: '',
              ...(bound.isCreatedHere(bound.handle) ? {} : { isReattach: true }),
              ...(bound.incarnationId ? { incarnationId: bound.incarnationId } : {})
            }
          : undefined
      )
    }
    const recoveredErrors = shownErrors.takeRecovered()
    recovery.markHealthy(result)
    for (const message of recoveredErrors) {
      openings.callbacks.onErrorCleared?.(message)
    }
  }

  function hostSnapshotOwnsLaunch(
    result: RemoteAgentSessionLaunchResult,
    environmentId: string
  ): boolean {
    if (result.disposition !== undefined || result.terminal.isReattach === true) {
      // Structured launches are host-owned; provisional teardown cannot close their canonical terminal during reconciliation.
      return true
    }
    const scopedPtyId = toRemoteRuntimePtyId(result.terminal.handle, environmentId)
    return (useAppStore.getState().tabsByWorktree[worktreeId ?? ''] ?? []).some(
      (tab) =>
        tab.ptyId === scopedPtyId ||
        (result.terminal.tabId !== undefined &&
          isWebTerminalSurfaceTabId(tab.id) &&
          toHostSessionTabId(tab.id) === result.terminal.tabId)
    )
  }

  function findReadyHostSessionHandle(
    snapshot: RuntimeMobileSessionTabsResult,
    hostTabId: string
  ): string | null {
    const ready = readyHostSurface(snapshot, hostTabId, leafId)
    if (!ready) {
      return null
    }
    bound.learnIncarnation(ready.incarnationId)
    return ready.handle
  }

  // Ends the pane under endedHandle once the host still confirms the retirement; the watch starts first so a replacement published meanwhile revives it.
  async function endRetiredHostSurface(
    retired: RetiredHostSurface,
    endedHandle: string,
    announceSpawn: boolean,
    isCurrent: () => boolean
  ): Promise<boolean> {
    const rebindWatch = startHostRebindWatch({ surfaceRetired: true })
    const [exited, stillRetired] = await Promise.all([
      callRuntimeForRecovery<{ terminal?: RuntimeTerminalShow }>('terminal.show', {
        terminal: retired.retiredHandle
      }).then(
        ({ terminal }) => (hostRecordsTerminalExit(terminal) ? terminal : undefined),
        () => undefined
      ),
      hostPaneStillHoldsExitedTerminal(retired.retiredHandle, retired).catch(() => false)
    ])
    if (!stillRetired || !isCurrent() || bound.ended) {
      rebindWatch?.dispose()
      return false
    }
    bound.bind(endedHandle)
    if (announceSpawn) {
      onPtySpawn?.(bound.ptyId)
    }
    retireWatchingForRebind(
      rebindWatch,
      hostRecordedExitCode(exited),
      retired.retiredHandle,
      retired.incarnationId ?? exited?.incarnationId ?? null
    )
    return true
  }

  // Why: pending host surfaces materialize only through activation.
  async function activateHostSessionSurface(
    hostTabId: string,
    worktree: string,
    intent: TabActivationIntent,
    timeoutMs?: number,
    call = callRuntime
  ): Promise<RuntimeMobileSessionTabsResult> {
    const hintParams = hostActivationResumeHintParams(intent, opts.resumeHintForUserOpen)
    return call<RuntimeMobileSessionTabsResult>(
      'session.tabs.activate',
      {
        worktree,
        tabId: hostTabId,
        ...(leafId ? { leafId } : {}),
        notifyClients: false,
        navigation: 'caller',
        intent,
        ...hintParams
      },
      timeoutMs
    )
  }

  async function waitForHostSessionHandle(
    hostTabId: string,
    isCurrent: () => boolean
  ): Promise<string | undefined | false | RetiredHostSurface> {
    if (!worktreeId) {
      return undefined
    }
    const worktree = toRuntimeWorktreeSelector(worktreeId)
    let activated: RuntimeMobileSessionTabsResult | undefined
    try {
      // Why: this runs when the pane itself is opened/attached — the user's wake gesture.
      activated = await activateHostSessionSurface(hostTabId, worktree, 'user')
    } catch (error) {
      // Activation cannot distinguish pre-hydration from true absence; only scoped inventory may prove removal (#21852).
      if (!isMissingHostSurfaceError(error)) {
        throw error
      }
    }
    const immediate = activated ? findReadyHostSessionHandle(activated, hostTabId) : undefined
    if (immediate) {
      return immediate
    }

    const startedAt = Date.now()
    let pollMs = HOST_SESSION_ATTACH_POLL_MS
    let nextRequest: 'activate' | 'list' = 'list'
    let activationOutcomeUnknown = false
    let siblingOnlyAbsenceSeen = false
    while (isCurrent()) {
      const remainingMs = HOST_SESSION_ATTACH_TIMEOUT_MS - (Date.now() - startedAt)
      if (remainingMs <= 0) {
        return undefined
      }
      // Why: host mirrors can publish before their PTY handle is ready, but a stuck pending surface must not poll forever.
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remainingMs)))
      pollMs = Math.min(pollMs * 2, HOST_SESSION_POLL_MAX_MS)
      // Why: an RPC left on its own 15s default would stretch this bounded wait to ~30s before the pane reports any terminal state.
      const requestRemainingMs = HOST_SESSION_ATTACH_TIMEOUT_MS - (Date.now() - startedAt)
      if (requestRemainingMs <= 0) {
        return undefined
      }
      const request = nextRequest
      let snapshot: RuntimeMobileSessionTabsResult
      try {
        // Why: a joined pre-publication inventory cannot prove this leaf is gone (#20923).
        snapshot =
          request === 'list'
            ? (
                await listRemoteRuntimeSessionTabsAfterCurrentInFlight({
                  environmentId: currentRuntimeEnvironmentId,
                  worktreeId,
                  load: async () => ({
                    snapshot: await callRuntime<RuntimeMobileSessionTabsResult>(
                      'session.tabs.list',
                      {
                        worktree
                      },
                      requestRemainingMs
                    )
                  })
                })
              ).snapshot
            : await activateHostSessionSurface(hostTabId, worktree, 'user', requestRemainingMs)
      } catch (error) {
        if (request === 'list') {
          throw error
        }
        // Activation failure proves no absence, including old-method errors; ambiguous activation may already have spawned and cannot be repeated blindly.
        activationOutcomeUnknown = true
        nextRequest = 'list'
        continue
      }
      const handle = findReadyHostSessionHandle(snapshot, hostTabId)
      if (handle) {
        return handle
      }
      if (request === 'activate') {
        // Why: an activation response can race host publication, so inventory — not this snapshot — decides what exists.
        nextRequest = 'list'
        continue
      }
      const retired = retiredHostSurface(snapshot, hostTabId, leafId)
      if (retired) {
        return retired
      }
      if (hostPaneSurfaces(snapshot, hostTabId, leafId).length === 0) {
        const siblingStillExists = hostTabSurfaces(snapshot, hostTabId).length > 0
        if (siblingStillExists) {
          // One listing can predate this leaf's split, so only a second one proves it closed (#20917).
          if (siblingOnlyAbsenceSeen) {
            return false
          }
          siblingOnlyAbsenceSeen = true
        }
        // Missing tab surfaces during republish remain unknown and use bounded polling.
        nextRequest = 'list'
        continue
      }
      siblingOnlyAbsenceSeen = false
      // Why: a host relaunch republishes the surface unmaterialized, and only activation can mint its PTY — list-only polling waits forever.
      nextRequest = activationOutcomeUnknown ? 'list' : 'activate'
    }
    return undefined
  }

  function waitForHostSessionAttachRetry(recoveryEpoch: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false
      const settle = (retry: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        if (settleHostSessionAttachRetry === settle) {
          settleHostSessionAttachRetry = null
        }
        // Why: this wait is single-shot, so replaying it after the cutoff would strand the pane in 'recovering' with no RPC in flight.
        recovery.discardPendingRetry(scheduledRetry)
        resolve(retry)
      }
      const scheduledRetry = (): void => {
        settle(true)
      }
      settleHostSessionAttachRetry?.(false)
      settleHostSessionAttachRetry = settle
      if (!recovery.schedule(recoveryEpoch, scheduledRetry)) {
        settle(false)
      }
    })
  }

  async function waitForHostSessionHandleWithRecovery(
    hostTabId: string,
    isCurrent: () => boolean,
    outcome: { boundedWaitEnded: boolean }
  ): Promise<string | undefined | false | RetiredHostSurface> {
    let recoveryEpoch = recovery.isActive ? recovery.currentEpoch : undefined
    while (isCurrent()) {
      try {
        const hostHandle = await waitForHostSessionHandle(hostTabId, isCurrent)
        if (!isCurrent()) {
          return undefined
        }
        outcome.boundedWaitEnded = hostHandle === undefined
        if (recoveryEpoch !== undefined && !recovery.isCurrent(recoveryEpoch)) {
          return undefined
        }
        return hostHandle
      } catch (error) {
        if (!isRecoverablePaneBindingError(error) || !isCurrent()) {
          throw error
        }
        if (recoveryEpoch !== undefined && !recovery.isCurrent(recoveryEpoch)) {
          return undefined
        }
        recoveryEpoch ??= recovery.begin()
        if (!(await waitForHostSessionAttachRetry(recoveryEpoch)) || !isCurrent()) {
          return undefined
        }
      }
    }
    return undefined
  }

  async function waitForResubscribeHostSessionHandle(
    hostTabId: string,
    previousHandle: string,
    replacementPolicy: HostHandleReplacementPolicy,
    recoveryEpoch: number
  ): Promise<string | null | undefined | RetiredHostSurface> {
    if (!worktreeId) {
      return null
    }
    const worktree = toRuntimeWorktreeSelector(worktreeId)
    const startedAt = Date.now()
    let pollMs = HOST_SESSION_ATTACH_POLL_MS
    // Why: list-only polling cannot recreate a host PTY lost across desktop generations.
    let nextRequest: 'activate' | 'list' = 'activate'
    let lastRequestError: unknown = null
    let lastReadyHandle: string | null = null
    const finishBoundedWait = (): string | undefined => {
      const effectivePolicy = handleReplacement.effective(previousHandle, replacementPolicy)
      if (effectivePolicy === 'prefer-replacement' && lastReadyHandle) {
        return lastReadyHandle
      }
      if (lastRequestError) {
        console.warn(
          '[remote-runtime-pty] host session recovery request failed during reconnect:',
          runtimeTerminalErrorMessage(lastRequestError)
        )
      }
      // Why: a bounded wait without removal evidence is unknown liveness; keep the pane for a later snapshot to reattach.
      return undefined
    }
    while (
      !bound.destroyed &&
      bound.connected &&
      bound.handle === previousHandle &&
      recovery.isCurrent(recoveryEpoch)
    ) {
      const requestRemainingMs = HOST_SESSION_ATTACH_TIMEOUT_MS - (Date.now() - startedAt)
      if (requestRemainingMs <= 0) {
        return finishBoundedWait()
      }
      const request = nextRequest
      if (request === 'activate' && userWakeRequested) {
        resubscribeWokeForUse = true
      }
      try {
        // Why: a joined pre-publication inventory cannot prove this leaf is gone (#20923).
        const listed =
          request === 'list'
            ? (
                await listRemoteRuntimeSessionTabsAfterCurrentInFlight({
                  environmentId: currentRuntimeEnvironmentId,
                  worktreeId,
                  load: async () => ({
                    snapshot: await callRuntimeForRecovery<RuntimeMobileSessionTabsResult>(
                      'session.tabs.list',
                      {
                        worktree
                      },
                      requestRemainingMs
                    )
                  })
                })
              ).snapshot
            : // Reconnect is machinery: only the user's wake (a reveal or key) wakes a slept pane.
              await activateHostSessionSurface(
                hostTabId,
                worktree,
                userWakeRequested ? 'user' : 'automatic',
                requestRemainingMs,
                callRuntimeForRecovery
              )
        lastRequestError = null
        const nextHandle = findReadyHostSessionHandle(listed, hostTabId)
        if (nextHandle) {
          lastReadyHandle = nextHandle
        }
        const effectivePolicy = handleReplacement.effective(previousHandle, replacementPolicy)
        if (nextHandle && (effectivePolicy === 'reuse' || nextHandle !== previousHandle)) {
          return nextHandle
        }
        // A ready ended handle may still own a live PTY; same-handle recovery avoids a 15s replacement wait on every switch (#27178).
        if (
          nextHandle === previousHandle &&
          effectivePolicy === 'prefer-replacement' &&
          !unconfirmedSends.isWaitingOn(previousHandle)
        ) {
          return nextHandle
        }
        if (request === 'list') {
          const retired = retiredHostSurface(listed, hostTabId, leafId, previousHandle)
          if (retired) {
            return retired
          }
          if (hostPaneSurfaces(listed, hostTabId, leafId).length > 0) {
            if (!nextHandle) {
              // Why: the surface is published but unmaterialized, and only activation can mint its PTY.
              nextRequest = 'activate'
            }
          } else if (hostSnapshotAffirmsWorktreeContents(listed)) {
            return null
          }
          // Why: an unpublished frame from a relaunched host is unknown liveness, so keep asking.
        } else {
          // Why: an activation response can race host publication, so inventory — not this snapshot — decides what exists.
          nextRequest = 'list'
        }
      } catch (error) {
        // Why: the inventory can race the reconnect that invalidated the handle; unknown liveness must not retire the pane.
        if (isPairingRefusedError(error)) {
          throw error
        }
        lastRequestError = error
        if (request === 'activate') {
          // Why: no activation failure is absence proof, whether the surface is missing or the host predates the method.
          nextRequest = 'list'
        }
      }
      const remainingMs = HOST_SESSION_ATTACH_TIMEOUT_MS - (Date.now() - startedAt)
      if (remainingMs <= 0) {
        return finishBoundedWait()
      }
      // Why: a stale response can precede its replacement; bounded backoff avoids retrying the stale handle in a hot loop.
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remainingMs)))
      pollMs = Math.min(pollMs * 2, HOST_SESSION_POLL_MAX_MS)
    }
    return undefined
  }

  // Why: the reconnect button and a parked external trigger revive a pane the same way — replay whichever entry point opened it.
  function replayLastTransportEntryPoint(): boolean {
    if (bound.destroyed || bound.ended || bound.connected) {
      return false
    }
    if (openings.lastAttach) {
      attachPane(openings.lastAttach, true)
      return true
    }
    if (openings.lastConnect) {
      void connectHoldingRestoredInput(openings.lastConnect, true)
      return true
    }
    return false
  }

  // Recoverable connect failure proves contact loss, not process death; retain the retry path that can still reach the pane (#12684).
  function retryAfterRecoverableConnectFailure(nextEpoch: number): void {
    if (bound.destroyed || bound.ended) {
      return
    }
    if (bound.connected && bound.handle) {
      scheduleResubscribeAfterTransportClose(handleReplacement.effective(bound.handle), nextEpoch)
      return
    }
    replayLastTransportEntryPoint()
  }

  // Schedule bounded auto-retries and retain a parked retry after deadline so external triggers always have work to revive.
  function scheduleConnectRetryAfterRecoverableFailure(): void {
    if (bound.destroyed) {
      return
    }
    // Ambiguous creates require explicit reconciliation-gated retry; automatic replay could repeatedly probe an incapable runtime.
    if (terminalCreateNeedsReconciliation || agentSessionRequiresHostAuthorityReplay) {
      recovery.markDisconnected()
      return
    }
    // Silent-drop RPCs can reject after deadline; park without restarting the whole recovery epoch.
    if (recovery.currentPhase === 'disconnected') {
      recovery.parkRetryAfterDeadline(retryAfterRecoverableConnectFailure)
      return
    }
    const recoveryEpoch = recovery.isActive ? recovery.currentEpoch : recovery.begin()
    if (!recovery.schedule(recoveryEpoch, retryAfterRecoverableConnectFailure)) {
      recovery.markDisconnected()
    }
  }

  /** Nothing retries until the user pairs again; the parked replay lets that, or Reconnect, reopen it. */
  function stopConnectOnPairingRefusal(): void {
    bound.stopOpening()
    setAwaitingSshSignIn(false)
    recovery.markDisconnected()
    scheduleConnectRetryAfterRecoverableFailure()
    emitRecoveryState()
  }

  async function resolveHostSessionPane(
    hostTabId: string
  ): Promise<RuntimeTerminalResolvePane | null> {
    if (!leafId || !worktreeId || resolvePaneUnavailable) {
      return null
    }
    try {
      const resolved = await callRuntimeForEnvironment<{ terminal: RuntimeTerminalResolvePane }>(
        currentRuntimeEnvironmentId,
        'terminal.resolvePane',
        { paneKey: `${hostTabId}:${leafId}`, worktreeId },
        undefined,
        undefined,
        true
      )
      // Why: wire data; an answer without a pane must read as unresolved, not throw past this catch.
      return resolved.terminal ?? null
    } catch (error) {
      if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
        resolvePaneUnavailable = true
      }
      return null
    }
  }

  async function attachHostSessionMirror(
    options: { cols?: number; rows?: number; sessionId?: string },
    notifySpawn = true,
    expectedAttachGeneration?: number,
    expectedLifecycleEpoch?: number
  ): Promise<PtyConnectResult | undefined> {
    if (!tabId || !isWebTerminalSurfaceTabId(tabId)) {
      return undefined
    }
    const isCurrent = (): boolean =>
      !bound.destroyed &&
      (expectedAttachGeneration === undefined ||
        openings.isCurrentAttach(expectedAttachGeneration)) &&
      (expectedLifecycleEpoch === undefined || openings.isCurrent(expectedLifecycleEpoch))
    const hostTabId = toHostSessionTabId(tabId)
    const paneHandle = options.sessionId
      ? getRemoteRuntimeTerminalHandle(options.sessionId)
      : bound.handle
    // The host's sleep record is what lets held keys follow into the new terminal; read before and after the
    // wait, since another client can commit the sleep while this open is still waiting.
    const hostSleptPaneTerminal = (): boolean =>
      Boolean(paneHandle && isHostSleptTerminal(currentRuntimeEnvironmentId, paneHandle))
    const sleptBeforeWait = hostSleptPaneTerminal()
    const waitOutcome = { boundedWaitEnded: false }
    // Why overlap: resolvePane is a read keyed only by the pane, so it need not wait an activation round trip.
    const earlyPaneResolution = resolveHostSessionPane(hostTabId)
    let hostHandle = await waitForHostSessionHandleWithRecovery(hostTabId, isCurrent, waitOutcome)
    if (hostHandle && typeof hostHandle !== 'string') {
      // A reattach ends the pty the pane already holds; a fresh open learns the ended one first, like a shell that died at once.
      const endedHandle = notifySpawn || !paneHandle ? hostHandle.retiredHandle : paneHandle
      if (await endRetiredHostSurface(hostHandle, endedHandle, notifySpawn, isCurrent)) {
        return undefined
      }
      // Why: the host no longer confirms the retirement, so the pane's process is unknown again and its retry must stay parkable.
      hostHandle = undefined
      waitOutcome.boundedWaitEnded = true
    }
    if (!isCurrent()) {
      return undefined
    }
    if (hostHandle === undefined) {
      bound.stopOpening()
      // Unknown missing handles need scheduled recovery, not silent connecting or event-only parking on a healthy link; scheduling still leaves a parked retry after deadline (#27178).
      const replayAttach = (): void => {
        replayLastTransportEntryPoint()
      }
      if (recovery.currentPhase === 'disconnected') {
        // Why: a bounded wait still in flight at the cutoff stays revivable; a settled single-shot retry wait does not.
        if (waitOutcome.boundedWaitEnded || stopReason) {
          recovery.parkRetryAfterDeadline(replayAttach)
        }
      } else {
        recovery.schedule(
          recovery.isActive ? recovery.currentEpoch : recovery.begin(),
          replayAttach
        )
      }
      emitRecoveryState()
      return undefined
    }
    if (!hostHandle) {
      bound.stopOpening()
      emitRecoveryState()
      shownErrors.show('Remote terminal was closed.')
      return undefined
    }
    const matchesHostHandle = (
      terminal: RuntimeTerminalResolvePane | null
    ): terminal is RuntimeTerminalResolvePane =>
      terminal !== null &&
      terminal.handle === hostHandle &&
      terminal.tabId === hostTabId &&
      terminal.leafId === leafId &&
      (!terminal.worktreeId || terminal.worktreeId === worktreeId)
    let resolvedPane = await earlyPaneResolution
    const activationIncarnationId = bound.incarnationId
    if (
      !matchesHostHandle(resolvedPane) ||
      (activationIncarnationId !== null &&
        (resolvedPane.incarnationId ?? null) !== activationIncarnationId)
    ) {
      // Why: activation can materialize the surface or learn its incarnation, so an earlier read may be stale.
      resolvedPane = await resolveHostSessionPane(hostTabId)
    }
    if (matchesHostHandle(resolvedPane)) {
      adoptExecutionMetadata(resolvedPane)
    }

    if (!isCurrent() || recovery.currentPhase === 'disconnected') {
      return undefined
    }
    const keysFollowWake = Boolean(
      paneHandle &&
      hostHandle !== paneHandle &&
      (sleptBeforeWait || hostSleptPaneTerminal()) &&
      keepsTypingThroughWake()
    )
    if (paneHandle && keysFollowWake) {
      // Why: opening a slept pane is the user's wake, so the terminal the host wakes it into is the one typed into.
      recoveryInputHold.retarget(paneHandle, { handle: hostHandle, incarnationId: null })
    }

    clearUserWake()

    bound.bind(hostHandle)
    shutdownOutput.register(bound.ptyId)
    bound.goLive()
    settleBindExpectation(hostHandle, keysFollowWake)
    desiredViewport = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24
    }
    if (notifySpawn) {
      onPtySpawn?.(bound.ptyId)
    }

    try {
      await subscribeToHandle()
    } catch (error) {
      if (!recoverAfterSubscribeFailure(error, hostHandle, bound.ptyId)) {
        throw error
      }
    }
    if (!bound.connected || !bound.ptyId || !isCurrent()) {
      return undefined
    }

    return {
      id: bound.ptyId,
      replay: '',
      isReattach: true,
      ...(bound.incarnationId ? { incarnationId: bound.incarnationId } : {})
    } satisfies PtyConnectResult
  }

  // Why relayed only: this computer's own WSL hosts wake just for calls tagged `wake`, and a background call can't wait on one.
  function onRelayedHost(): boolean {
    return parseRelayedWslHostEnvironmentId(currentRuntimeEnvironmentId) !== null
  }

  // Only the user wakes a host; only their Reconnect may also reconnect one that went down, as Connect does.
  function relayedCallTags(automatic: boolean): RelayedCallTags {
    if (!onRelayedHost()) {
      return {}
    }
    if (userAskedReconnect) {
      return { wake: true, personAsked: true }
    }
    if (userWakeRequested) {
      return { wake: true }
    }
    return automatic && !reopened ? { background: true } : {}
  }

  // A host still starting (a timeout) keeps its retries; one that refused the user would only be refused again.
  function noteUserWakeFailure(error: unknown, recoveryEpoch: number): void {
    if (
      !(error instanceof RuntimeRpcCallError) ||
      !isRecoverableRemoteRuntimeConnectionError(error) ||
      !recovery.isCurrent(recoveryEpoch)
    ) {
      return
    }
    stopReason = error.message
    if (wakeStopsWhenRefused && error.code === 'remote_runtime_unavailable') {
      recovery.markDisconnected()
    }
  }

  async function callRuntimeForEnvironment<TResult>(
    environmentId: string,
    method: string,
    params?: unknown,
    timeoutMs = 15_000,
    // The first open is the user's; once it fails, every repeat is the pane's own until they ask again.
    tags = relayedCallTags(recovery.currentPhase !== 'idle'),
    // Its refusal must not end an attempt the host's other answers let go on.
    optionalRead = false
  ): Promise<TResult> {
    const recoveryEpoch = recovery.currentEpoch
    const response = await window.api.runtimeEnvironments.call({
      selector: environmentId,
      method,
      params,
      timeoutMs,
      ...tags,
      expectedEnvironmentPairingRevision: pairing.requireCurrentRevision()
    })
    pairing.requireCurrentRevision()
    try {
      const result = unwrapRuntimeRpcResult(response as RuntimeRpcResponse<TResult>)
      if (tags.wake) {
        void relistRelayedWslHostAfterWake(environmentId)
      }
      return result
    } catch (error) {
      if (isPairingRefusedError(error)) {
        stopReason = error.message
      } else if (tags.wake && !optionalRead) {
        noteUserWakeFailure(error, recoveryEpoch)
      }
      // Why await: the caller's retry must read the new revision, not race the catalog re-read.
      await refreshRuntimeEnvironmentsAfterPairingChange(error)
      throw error
    }
  }

  async function callRuntime<TResult>(
    method: string,
    params?: unknown,
    timeoutMs = 15_000
  ): Promise<TResult> {
    return callRuntimeForEnvironment(currentRuntimeEnvironmentId, method, params, timeoutMs)
  }

  // Recovery on its own must not start a WSL host Orca stopped idle; only the user's gesture may.
  async function callRuntimeForRecovery<TResult>(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<TResult> {
    return callRuntimeForEnvironment(
      currentRuntimeEnvironmentId,
      method,
      params,
      timeoutMs,
      relayedCallTags(true)
    )
  }

  function cancelTerminalCreateRetryWait(): void {
    const waiting = terminalCreateRetryWait
    terminalCreateRetryWait = null
    if (waiting) {
      clearTimeout(waiting.timer)
      waiting.resolve(false)
    }
  }

  function waitForTerminalCreateRetry(delayMs: number): Promise<boolean> {
    if (bound.destroyed) {
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (terminalCreateRetryWait?.timer === timer) {
          terminalCreateRetryWait = null
        }
        resolve(!bound.destroyed)
      }, delayMs)
      timer.unref?.()
      terminalCreateRetryWait = { timer, resolve }
    })
  }

  function terminalCreateRecoveryCutoffReached(): boolean {
    return recovery.currentPhase === 'disconnected'
  }

  async function createWithUnknownOutcomeRecovery(
    kind: 'terminal' | 'agent-session',
    invoke: (
      timeoutMs: number,
      reconcileExisting: boolean
    ) => Promise<RemoteAgentSessionLaunchResult>,
    environmentId: string,
    expectedLifecycleEpoch: number
  ): Promise<RemoteAgentSessionLaunchResult | null> {
    let retryAttempt = 0
    // Ordinary create needs proven v2 replay support before retrying unknown outcomes; structured operations already carry that proof.
    let idempotencySupported = kind === 'agent-session'
    let reconcileExisting =
      kind === 'agent-session'
        ? agentSessionRequiresHostAuthorityReplay
        : terminalCreateNeedsReconciliation
    // Share recovery’s full deadline so create reconciliation cannot abandon while UI remains recovering without work.
    let recoveryDeadlineAt: number | null = recovery.isActive
      ? Date.now() + REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS
      : null
    let lastError: unknown =
      terminalCreateUnknownOutcomeError ?? new Error('Remote terminal creation was cancelled.')
    while (
      !bound.destroyed &&
      openings.isCurrent(expectedLifecycleEpoch) &&
      !terminalCreateRecoveryCutoffReached()
    ) {
      if (recoveryDeadlineAt !== null && recoveryDeadlineAt - Date.now() <= 0) {
        break
      }
      while (
        reconcileExisting &&
        !idempotencySupported &&
        !bound.destroyed &&
        openings.isCurrent(expectedLifecycleEpoch) &&
        !terminalCreateRecoveryCutoffReached()
      ) {
        let status: RuntimeStatus
        try {
          const statusRemainingMs =
            recoveryDeadlineAt === null ? 5_000 : recoveryDeadlineAt - Date.now()
          if (statusRemainingMs <= 0) {
            break
          }
          status = await callRuntimeForEnvironment<RuntimeStatus>(
            environmentId,
            'status.get',
            undefined,
            Math.min(5_000, statusRemainingMs)
          )
        } catch (statusError) {
          const statusClientError = toRemoteRuntimeClientErrorLike(statusError)
          if (!isRecoverableRemoteRuntimeConnectionError(statusClientError)) {
            throw statusError
          }
          // Why first: a newer open owns the recovery and the user's wake by now.
          if (bound.destroyed || !openings.isCurrent(expectedLifecycleEpoch)) {
            break
          }
          setAwaitingSshSignIn(false)
          clearUserWake()
          const startsRecovery = recoveryDeadlineAt === null
          recoveryDeadlineAt ??= Date.now() + REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS
          if (startsRecovery && !recovery.isActive) {
            recovery.begin()
          }
          const statusDelayMs =
            TERMINAL_CREATE_RETRY_DELAYS_MS[
              Math.min(retryAttempt, TERMINAL_CREATE_RETRY_DELAYS_MS.length - 1)
            ]
          retryAttempt += 1
          const remainingMs = recoveryDeadlineAt - Date.now()
          if (
            remainingMs <= 0 ||
            terminalCreateRecoveryCutoffReached() ||
            !(await waitForTerminalCreateRetry(Math.min(statusDelayMs, remainingMs)))
          ) {
            break
          }
          continue
        }
        if (!status.capabilities?.includes(TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY)) {
          throw lastError
        }
        idempotencySupported = true
      }
      if (
        bound.destroyed ||
        !openings.isCurrent(expectedLifecycleEpoch) ||
        (recoveryDeadlineAt !== null && recoveryDeadlineAt - Date.now() <= 0)
      ) {
        break
      }
      const createRemainingMs = recoveryDeadlineAt === null ? null : recoveryDeadlineAt - Date.now()
      if (createRemainingMs !== null && createRemainingMs <= 0) {
        break
      }
      try {
        return await invoke(Math.min(15_000, createRemainingMs ?? 15_000), reconcileExisting)
      } catch (error) {
        lastError = error
        const clientError = toRemoteRuntimeClientErrorLike(error)
        if (!isRecoverableRemoteRuntimeConnectionError(clientError)) {
          throw error
        }
        if (kind === 'agent-session') {
          agentSessionRequiresHostAuthorityReplay = true
        } else {
          terminalCreateNeedsReconciliation = true
        }
        terminalCreateUnknownOutcomeError ??= error
        reconcileExisting = true
        if (bound.destroyed || !openings.isCurrent(expectedLifecycleEpoch)) {
          break
        }
        setAwaitingSshSignIn(false)
        // This loop repeats without a phase change, so the user's wake ends here with its attempt.
        clearUserWake()
        const startsRecovery = recoveryDeadlineAt === null
        recoveryDeadlineAt ??= Date.now() + REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS
        if (startsRecovery && !recovery.isActive) {
          recovery.begin()
        }
        const remainingMs = recoveryDeadlineAt - Date.now()
        if (remainingMs <= 0 || terminalCreateRecoveryCutoffReached()) {
          break
        }
        const delayMs =
          TERMINAL_CREATE_RETRY_DELAYS_MS[
            Math.min(retryAttempt, TERMINAL_CREATE_RETRY_DELAYS_MS.length - 1)
          ]
        retryAttempt += 1
        if (!(await waitForTerminalCreateRetry(Math.min(delayMs, remainingMs)))) {
          break
        }
      }
    }
    return null
  }

  async function resolvePersistedHostPane(
    call = callRuntime
  ): Promise<PersistedHostPaneResolution> {
    if (!tabId || !leafId || !worktreeId) {
      return { kind: 'unavailable' }
    }
    const paneKey = `${tabId}:${leafId}`
    if (resolvePaneUnavailable) {
      return { kind: 'unavailable' }
    }
    let terminal: RuntimeTerminalResolvePane
    try {
      const resolved = await call<{ terminal: RuntimeTerminalResolvePane }>(
        'terminal.resolvePane',
        { paneKey, worktreeId }
      )
      terminal = resolved.terminal
    } catch (error) {
      const message = runtimeTerminalErrorMessage(error)
      if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
        resolvePaneUnavailable = true
        return { kind: 'unavailable' }
      }
      if (message.includes('terminal_not_found')) {
        // Why: the host's own pane registry answered, so this is removal evidence, not lost contact.
        return { kind: 'absent' }
      }
      if (message.includes('method_not_found')) {
        return { kind: 'unavailable' }
      }
      throw error
    }
    if (
      terminal.tabId !== tabId ||
      terminal.leafId !== leafId ||
      (terminal.worktreeId !== undefined && terminal.worktreeId !== worktreeId)
    ) {
      throw new Error('terminal_owner_mismatch')
    }
    if (terminal.worktreeId === undefined) {
      const worktree = toRuntimeWorktreeSelector(worktreeId)
      // Why: an inventory that started before resolvePane answered can predate this handle.
      const { snapshot: listed } = await listRemoteRuntimeSessionTabsAfterCurrentInFlight({
        environmentId: currentRuntimeEnvironmentId,
        worktreeId,
        load: async () => ({
          snapshot: await call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
            worktree
          })
        })
      })
      const exactLegacyOwner = hostPaneSurfaces(listed, tabId, leafId).some(
        (surface) => surface.status === 'ready' && surface.terminal === terminal.handle
      )
      if (!exactLegacyOwner) {
        // Why: legacy resolvePane responses lack worktree identity; only the scoped session snapshot can authorize adoption.
        throw new Error('terminal_owner_mismatch')
      }
    }
    return { kind: 'resolved', terminal }
  }

  async function adoptResolvedHostPane(
    terminal: RuntimeTerminalResolvePane,
    options: { cols?: number; rows?: number; existingPtyId?: string },
    notifySpawn = true,
    expectedAttachGeneration?: number,
    expectedRecoveryEpoch?: number,
    takeMultiplexer = getRemoteRuntimeTerminalMultiplexer
  ): Promise<PtyConnectResult | undefined> {
    if (
      bound.destroyed ||
      (expectedAttachGeneration !== undefined &&
        !openings.isCurrentAttach(expectedAttachGeneration))
    ) {
      return undefined
    }
    if (!notifySpawn) {
      rebindRemoteTerminalHandle(
        terminal.handle,
        terminal.incarnationId ?? null,
        bound.ptyId ?? options.existingPtyId ?? null
      )
    } else {
      const previousPtyId = bound.ptyId
      bound.bind(terminal.handle)
      shutdownOutput.unregister(previousPtyId)
      shutdownOutput.register(bound.ptyId)
    }
    adoptExecutionMetadata(terminal)
    if (!bound.ptyId) {
      return undefined
    }
    bound.goLive()
    settleBindExpectation(terminal.handle)
    desiredViewport = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24
    }
    if (notifySpawn) {
      onPtySpawn?.(bound.ptyId)
    }
    emitRecoveryState()
    try {
      await subscribeToHandle(expectedRecoveryEpoch, false, takeMultiplexer)
    } catch (error) {
      if (recovery.hasOwnerRefresh) {
        throw error
      }
      if (!recoverAfterSubscribeFailure(error, terminal.handle, bound.ptyId)) {
        throw error
      }
    }
    if (
      bound.destroyed ||
      !bound.connected ||
      !bound.ptyId ||
      (expectedAttachGeneration !== undefined &&
        !openings.isCurrentAttach(expectedAttachGeneration))
    ) {
      return undefined
    }
    return {
      id: bound.ptyId,
      replay: '',
      isReattach: true,
      ...(bound.incarnationId ? { incarnationId: bound.incarnationId } : {})
    }
  }

  function reconcilePaneOwner(
    options: { cols?: number; rows?: number; existingPtyId?: string },
    expectedLifecycle = openings.epoch
  ): Promise<PtyConnectResult | undefined> {
    if (
      bound.destroyed ||
      !openings.isCurrent(expectedLifecycle) ||
      recovery.currentPhase === 'disconnected'
    ) {
      return Promise.resolve(undefined)
    }
    const generation = openings.attachNumber
    const epoch = recovery.begin()
    const current = () =>
      !bound.destroyed &&
      openings.isCurrent(expectedLifecycle) &&
      openings.isCurrentAttach(generation) &&
      recovery.isCurrent(epoch)
    const claim = recovery.claimOwnerRefresh(epoch, (nextEpoch) => {
      if (
        bound.destroyed ||
        !openings.isCurrent(expectedLifecycle) ||
        !openings.isCurrentAttach(generation)
      ) {
        return
      }
      if (nextEpoch === epoch) {
        void resolveOwner()
      } else {
        void reconcilePaneOwner(options, expectedLifecycle)
      }
    })
    if (!claim) {
      return Promise.resolve(undefined)
    }
    function exhaust(): void {
      if (!current()) {
        return
      }
      streamLink.fence()
      streamLink.close()
      bound.stopOpening()
      bound.goOffline()
      recovery.markDisconnected()
      shownErrors.show(ownerChanged)
      emitRecoveryState(true)
    }
    async function resolveOwner(): Promise<void> {
      if (!current()) {
        return
      }
      holdUnsentPendingInput()
      streamLink.close()
      bound.goOffline()
      bound.resumeOpening()
      try {
        const resolution = await resolvePersistedHostPane(callRuntimeForRecovery)
        if (!current()) {
          return
        }
        if (resolution.kind !== 'resolved') {
          exhaust()
          return
        }
        await adoptResolvedHostPane(resolution.terminal, options, false, generation, epoch)
      } catch (error) {
        if (!current()) {
          return
        }
        if (runtimeTerminalErrorMessage(error).includes(ownerChanged)) {
          exhaust()
        } else if (isRecoverablePaneBindingError(error)) {
          recovery.parkOwnerRefresh(epoch)
          bound.stopOpening()
          emitRecoveryState(true)
        } else {
          handleRemoteTerminalError(error)
        }
      }
    }
    if (claim.started) {
      void resolveOwner()
      emitRecoveryState(true)
    } else {
      exhaust()
    }
    return claim.promise
  }

  function recoverExpiredHostPane(): void {
    const expiredHandle = bound.handle
    if (!expiredHandle || !tabId || !leafId || !worktreeId || recoveringPaneHandle) {
      return
    }
    const recoverySubscriptionGeneration = streamLink.generation
    const opening = openings.mark()
    recoveringPaneHandle = expiredHandle
    bound.goOffline()
    clearPendingViewportClaim()
    streamLink.close()
    const hostTabId = isWebTerminalSurfaceTabId(tabId) ? toHostSessionTabId(tabId) : tabId
    void callRuntime<{ terminal: RuntimeTerminalResolvePane }>('terminal.recoverPane', {
      paneKey: `${hostTabId}:${leafId}`,
      worktreeId,
      expectedTerminal: expiredHandle
    })
      .then(async ({ terminal }) => {
        if (bound.destroyed || bound.handle !== expiredHandle || !openings.owns(opening)) {
          return
        }
        const previousIncarnationId = bound.incarnationId
        adoptExecutionMetadata(terminal)
        const replacedPtyId = bound.ptyId
        bound.bind(terminal.handle)
        shutdownOutput.unregister(replacedPtyId)
        shutdownOutput.register(bound.ptyId)
        bound.goLive()
        if (
          replacedPtyId &&
          (replacedPtyId !== bound.ptyId || previousIncarnationId !== bound.incarnationId)
        ) {
          if (replacedPtyId !== bound.ptyId) {
            replaceFitOverridePtyId(replacedPtyId, bound.ptyId)
            replaceDriverPtyId(replacedPtyId, bound.ptyId)
            discardUnconfirmedInput()
            opts.onTerminalReplaced?.()
          }
          if (bound.incarnationId) {
            onPtyRebind?.(bound.ptyId, replacedPtyId, bound.incarnationId)
          } else {
            onPtyRebind?.(bound.ptyId, replacedPtyId)
          }
        }
        if (!openings.owns(opening)) {
          return
        }
        const launchResult = parseTerminalAttachmentLaunchResult({
          ...terminalLaunchFacts(terminal),
          ptyId: terminal.ptyId,
          incarnationId: terminal.incarnationId
        })
        if (
          launchResult &&
          openings.owns(opening) &&
          streamLink.isCurrent(recoverySubscriptionGeneration) &&
          pairing.isCurrent()
        ) {
          try {
            opening.callbacks.onLaunchResult?.(launchResult)
          } catch (error) {
            console.warn('Terminal launch result bookkeeping failed', error)
          }
        }
        if (openings.owns(opening)) {
          await subscribeToHandle()
        }
      })
      .catch((error) => {
        if (!bound.destroyed && bound.handle === expiredHandle && openings.owns(opening)) {
          shownErrors.show(runtimeTerminalErrorMessage(error))
        }
      })
      .finally(() => {
        if (recoveringPaneHandle === expiredHandle) {
          recoveringPaneHandle = null
        }
      })
  }

  async function closeRemoteTerminal(
    handleOverride?: string,
    environmentId = currentRuntimeEnvironmentId
  ): Promise<void> {
    const targetHandle = handleOverride ?? bound.handle
    if (!targetHandle) {
      return
    }
    try {
      await callRuntimeForEnvironment(
        environmentId,
        'terminal.close',
        { terminal: targetHandle },
        undefined,
        {}
      )
    } catch {
      // Best-effort parity with local disconnect/kill.
    }
  }

  function recoveryBlocksIo(): boolean {
    return recovery.isActive || recovery.currentPhase === 'disconnected'
  }

  function inputBlocked(): boolean {
    return recoveryBlocksIo() && !streamLink.acceptsInput()
  }

  // Hold typing for the known terminal during binding/recovery and through bounded disconnected grace (#25784).
  function shouldHoldInput(): boolean {
    if (bound.destroyed || bound.ended) {
      return false
    }
    if (bound.handle === null) {
      return recoveryInputHold.isHoldingBeforeBind()
    }
    if (recovery.currentPhase === 'disconnected') {
      return !discardExpiredDisconnectedInput()
    }
    return (
      heldInputRelease?.waitingForValidation === true ||
      (recovery.isActive && !streamLink.acceptsInput()) ||
      (bound.connecting && !bound.connected) ||
      recoveryInputHold.isHolding()
    )
  }

  function discardExpiredDisconnectedInput(): boolean {
    if (!disconnectedInputGrace.isExpired()) {
      return false
    }
    discardPendingInput()
    return true
  }

  function discardPendingInput(replaced?: 'replaced'): void {
    heldInputRelease = null
    recoveryInputHold.discard(replaced)
    if (replaced) {
      discardUnconfirmedInput()
    } else {
      inputJournal.discard()
    }
  }

  // Sent to the old terminal but never confirmed, so it may be lost; the new one must not get it.
  function discardUnconfirmedInput(): void {
    const mayBeLost = unconfirmedSends.takePossiblyLost() || inputJournal.hasUnacknowledgedInput()
    inputJournal.discard()
    if (mayBeLost) {
      reportTypingLostToReplacement()
    }
  }

  function reportTypingLostToReplacement(): void {
    if (!bound.destroyed) {
      opts.onTypingDiscardedAtReplacement?.()
    }
  }

  // Why: these bytes never reached a stream, so holding them for the reattach cannot duplicate them.
  function holdUnsentInput(text: string): void {
    if (shouldHoldInput()) {
      recoveryInputHold.enqueue(holdEndpoint(), text, 'driving')
    }
  }

  function holdUnsentPendingInput(): void {
    for (const segment of pendingClaimInput) {
      if (!segment.queryReply) {
        holdUnsentInput(segment.text)
      }
    }
    pendingClaimInput = []
    pendingClaimQueryReplyCount = 0
    inputBatcher.flush()
  }

  // Why: reserves this key's slot behind input still in size validation, which reaches the hold first.
  function holdAcceptedAfterValidation(
    data: string,
    inputKind: TerminalInputKind,
    options: AcceptedInputOptions | undefined
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let ran = false
      inputBatcher.enqueueAfterValidation(() => {
        ran = true
        inputBatcher.flush()
        resolve(
          shouldHoldInput()
            ? recoveryInputHold.enqueueAccepted(holdEndpoint(), data, inputKind, options)
            : sendInputAcceptedToRuntime(data, inputKind, options)
        )
      })
      // Why: a cleared batcher skips the reserved slot; settle instead of hanging the caller.
      void inputBatcher.drain().then(() => {
        if (!ran) {
          resolve(false)
        }
      })
    })
  }

  // Why: a host that acks input dedupes by sequence, so resending what it may already have is safe.
  function resumeSequencedInput(
    stream: RemoteRuntimeMultiplexedTerminal,
    boundHandle: string
  ): void {
    if (stream.acknowledgesInput()) {
      inputJournal.resume(stream, bound.endpoint(boundHandle))
    } else {
      // Why: without acks, delivery of earlier bytes is unknown; replaying could run them twice.
      inputJournal.discard()
    }
    // Any replacement is reported by now; a later one must not count input meant for this terminal.
    unconfirmedSends.takePossiblyLost()
  }

  function sequencedInputTarget() {
    const boundHandle = bound.handle
    if (bound.destroyed || bound.ended || !bound.connected || !boundHandle || inputBlocked()) {
      return null
    }
    const stream = streamLink.current(boundHandle)
    return stream?.acknowledgesInput() ? { stream, endpoint: bound.endpoint(boundHandle) } : null
  }

  // Unbound restored-screen typing stays scoped to its expected terminal until connect settles, never a replacement (#10065).
  function holdEndpoint(): RemoteRuntimeInputEndpoint | null {
    return bound.handle && !recoveryInputHold.isHoldingBeforeBind()
      ? bound.endpoint(bound.handle)
      : null
  }

  // Why: releases a stale hold first, so the hold check reads the handle that release left bound.
  function releaseThenShouldHold(inputKind: TerminalInputKind): boolean {
    if (recoveryInputHold.isHolding() && !recoveryInputHold.isHoldingBeforeBind()) {
      releaseHeldInput()
    }
    return inputKind !== 'query-reply' && shouldHoldInput()
  }

  // Why: the pane's own gate, re-read now; startup work (an agent resume) must not run behind typed keys.
  function keepsTypingThroughWake(): boolean {
    return opts.bufferInputUntilConnect === true && opts.releasePreconnectInput?.() !== false
  }

  function requestUserWake(from: 'key' | 'reveal' | 'reconnect'): void {
    if (
      bound.destroyed ||
      bound.ended ||
      recovery.currentPhase === 'idle' ||
      !isWebTerminalSurfaceTabId(tabId ?? '')
    ) {
      return
    }
    userAskedReconnect ||= from === 'reconnect'
    // Why not a key: stopping at each refusal would flap the banner while the user types.
    wakeStopsWhenRefused ||=
      userAskedReconnect || (from === 'reveal' && recovery.currentPhase === 'disconnected')
    // Why the edge only: one wake per gesture; a retry per key would cancel backoff and flap the banner.
    if (userWakeRequested) {
      return
    }
    userWakeRequested = true
    if (bound.handle && isHostSleptTerminal(currentRuntimeEnvironmentId, bound.handle)) {
      sleptWakeHandle = bound.handle
    }
    if (!recovery.retryNow()) {
      dropUserWakeWithoutAttempt()
    }
  }

  // Why: with no attempt running or due to carry it, a wake would linger until some reconnect much later.
  function dropUserWakeWithoutAttempt(): void {
    if (!recovery.isActive || recovery.awaitingExternalTrigger) {
      clearUserWake()
    }
  }

  function settleBindExpectation(boundHandle: string, keysFollowWake = false): void {
    const pending = bindExpectation
    bindExpectation = null
    if (!pending) {
      return
    }
    const endpoint = pending.expectation.endpoint
    if (endpoint && endpoint.handle !== boundHandle && !keysFollowWake) {
      // Why: keys typed at the old screen never reach its replacement (#10065); dropping them here shows the notice.
      inputBatcher.clear()
      discardPendingInput()
    }
    recoveryInputHold.settleExpectation(
      pending.expectation,
      true,
      pending.wake ? { handle: boundHandle, incarnationId: null } : undefined
    )
  }

  // Why: only a connect naming this transport's own remote id restores a terminal typing may reach.
  function restoredInputEndpoint(sessionId: string | undefined): RemoteRuntimeInputEndpoint | null {
    const restoredHandle = sessionId ? getRemoteRuntimeTerminalHandle(sessionId) : null
    return restoredHandle &&
      toRemoteRuntimePtyId(restoredHandle, currentRuntimeEnvironmentId) === sessionId
      ? { handle: restoredHandle, incarnationId: null }
      : null
  }

  function releaseHeldInput(): void {
    const boundHandle = bound.handle
    if (bound.destroyed || bound.ended || !boundHandle) {
      discardPendingInput()
      return
    }
    const stream = streamLink.current(boundHandle)
    if (
      !bound.connected ||
      inputBlocked() ||
      !(streamLink.isReady || streamLink.acceptsInput()) ||
      !stream
    ) {
      return
    }
    if (heldInputRelease?.stream === stream) {
      return
    }
    if (!recoveryInputHold.isHolding()) {
      resumeSequencedInput(stream, boundHandle)
      return
    }
    const release = { stream, waitingForValidation: inputBatcher.hasPendingValidation() }
    heldInputRelease = release
    if (release.waitingForValidation) {
      const targetLifecycleEpoch = openings.epoch
      void (async () => {
        do {
          await inputBatcher.drain()
        } while (heldInputRelease === release && inputBatcher.hasPendingValidation())
        if (heldInputRelease !== release) {
          return
        }
        release.waitingForValidation = false
        if (
          openings.isCurrent(targetLifecycleEpoch) &&
          bound.handle === boundHandle &&
          streamLink.current(boundHandle) === stream
        ) {
          releaseValidatedHeldInput(stream, boundHandle)
        } else {
          heldInputRelease = null
        }
      })()
      return
    }
    releaseValidatedHeldInput(stream, boundHandle)
  }

  function releaseValidatedHeldInput(
    stream: RemoteRuntimeMultiplexedTerminal,
    boundHandle: string
  ): void {
    const release = heldInputRelease
    if (
      bound.destroyed ||
      bound.ended ||
      !bound.connected ||
      bound.handle !== boundHandle ||
      inputBlocked() ||
      !(streamLink.isReady || streamLink.acceptsInput())
    ) {
      heldInputRelease = null
      return
    }
    // Why: the debounce suffix belongs after the held prefix, never ahead of its replay.
    const pending = inputBatcher.takePending()
    if (pending) {
      recoveryInputHold.enqueue(holdEndpoint(), pending, 'driving')
    }
    // Why first: journaled bytes were typed before anything in the hold.
    resumeSequencedInput(stream, boundHandle)
    const active = recoveryInputHold.release(bound.endpoint(boundHandle), {
      isCurrent: () => bound.connected && bound.handle === boundHandle && !inputBlocked(),
      // Why: the 1 Mi-code-unit hold fits the 16 MiB ceiling; one journal batch survives a mid-send outage.
      sendInput: (data) => {
        const current = streamLink.current(boundHandle)
        if (!current?.acknowledgesInput()) {
          return sendInputNow(data)
        }
        inputJournal.send(current, bound.endpoint(boundHandle), inputSegments(data))
        return true
      },
      sendInputImmediate: (data) => sendInputImmediateNow(data),
      sendInputAccepted: sendInputAcceptedToRuntime,
      continuesAfterFailedWrite: () => streamLink.current(boundHandle)?.acknowledgesInput() === true
    })
    const settle = (): void => {
      if (heldInputRelease === release) {
        heldInputRelease = null
      }
    }
    if (active) {
      void active.done.then(settle, settle)
    } else {
      settle()
    }
  }

  async function sendInputAcceptedToRuntime(
    data: string,
    _inputKind?: TerminalInputKind,
    options?: AcceptedInputOptions
  ): Promise<boolean> {
    const signal = options?.signal
    const targetHandle = bound.handle
    if (!bound.connected || !targetHandle || inputBlocked() || signal?.aborted) {
      return false
    }
    if (!data) {
      return true
    }
    await inputBatcher.drain()
    if (!bound.connected || bound.handle !== targetHandle || inputBlocked()) {
      return false
    }
    if (pendingViewportClaim && !streamLink.current(targetHandle)) {
      const ready = await new Promise<boolean>((resolve) => {
        viewportClaimReadyWaiters.add(resolve)
      })
      if (!ready || !bound.connected || bound.handle !== targetHandle) {
        return false
      }
    }
    // Why: normal sendInput may be awaiting size validation; drain it before acknowledged writes so terminal bytes stay ordered.
    const pendingTyping = inputBatcher.takePending()
    const text = `${pendingTyping}${data}`
    try {
      const tooLarge = isTerminalInputTooLargeWithDeferredMeasurement(text)
      if (typeof tooLarge === 'boolean' ? tooLarge : await tooLarge) {
        return false
      }
    } catch {
      return false
    }
    if (signal?.aborted) {
      return false
    }
    const stream = streamLink.current(targetHandle)
    if (stream?.acknowledgesInput()) {
      return sendSequencedInputAccepted(stream, targetHandle, pendingTyping, data, signal)
    }
    try {
      for (const chunk of iterateTerminalInputChunks(text)) {
        if (
          !bound.connected ||
          bound.handle !== targetHandle ||
          inputBlocked() ||
          signal?.aborted
        ) {
          return false
        }
        // Why: acknowledged sends order behind pending debounce text but must not collapse large paste back into one remote RPC.
        const result = await unconfirmedSends.trackTyping(
          targetHandle,
          callRuntime<{ send: RuntimeTerminalSend }>('terminal.send', {
            terminal: targetHandle,
            text: chunk,
            client: { id: clientId, type: 'desktop' },
            ...(desiredViewport ? { viewport: desiredViewport, claimViewport: true as const } : {})
          })
        )
        if (result.send.accepted !== true) {
          return false
        }
      }
      return true
    } catch (error) {
      // Why: stale-handle errors must retire the mirror (recoverable via next snapshot), not dead-end in a red xterm banner (#7718).
      if (bound.handle === targetHandle) {
        handleRemoteTerminalError(error)
      }
      return false
    }
  }

  // Why: accepted keys (Ctrl+C, Escape, paste) share the typing sequence, so an outage replays them in place.
  function sendSequencedInputAccepted(
    stream: RemoteRuntimeMultiplexedTerminal,
    targetHandle: string,
    pendingTyping: string,
    text: string,
    signal: AbortSignal | undefined
  ): Promise<boolean> {
    const endpoint = bound.endpoint(targetHandle)
    // Why its own sequences: aborting the caller's bytes must not cancel typing batched ahead of them.
    inputJournal.send(stream, endpoint, inputSegments(pendingTyping))
    const seqs = inputJournal.send(stream, endpoint, inputSegments(text))
    const acknowledged = seqs.map((seq) => inputJournal.whenAcknowledged(seq))
    signal?.addEventListener('abort', () => seqs.forEach((seq) => inputJournal.cancel(seq)), {
      once: true
    })
    return Promise.all(acknowledged).then((results) => results.every(Boolean))
  }

  function notifyWriteUnavailable(): void {
    if (!bound.destroyed) {
      openings.callbacks.onWriteUnavailable?.()
    }
  }

  const sendUnacknowledgedInput = (
    text: string,
    queryReply = false,
    flagQueryReply = queryReply
  ): boolean => {
    const targetHandle = bound.handle
    const targetLifecycleEpoch = openings.epoch
    if (!bound.connected || !targetHandle || inputBlocked()) {
      return false
    }
    const stream = streamLink.current(targetHandle)
    if (
      !queryReply &&
      (heldInputRelease?.waitingForValidation || (!stream && recoveryInputHold.isHolding()))
    ) {
      return recoveryInputHold.enqueue(holdEndpoint(), text, 'driving')
    }
    if (stream?.acknowledgesInput()) {
      // Why true even if unsent: a failed write closes this stream, and the reattach replays the journal.
      inputJournal.send(stream, bound.endpoint(targetHandle), [
        { text, queryReply, ...(flagQueryReply !== queryReply ? { flagQueryReply } : {}) }
      ])
      return true
    }
    if (stream?.sendInput(text, undefined, flagQueryReply)) {
      return true
    }
    if (pendingViewportClaim) {
      // Why: a claim during subscribe/reconnect has no stream record yet; hold its input so the stream emits claim+input in one order.
      queuePendingClaimInput(text, queryReply, flagQueryReply)
      return true
    }
    unconfirmedSends.beginFallback()
    const request = callRuntime<{ send: RuntimeTerminalSend }>('terminal.send', {
      terminal: targetHandle,
      text,
      client: { id: clientId, type: 'desktop' },
      ...(desiredViewport ? { viewport: desiredViewport, claimViewport: true as const } : {})
    })
    void (
      queryReply
        ? unconfirmedSends.track(targetHandle, request)
        : unconfirmedSends.trackTyping(targetHandle, request)
    )
      .then((result) => {
        unconfirmedSends.noteFallbackAnswer(result.send.accepted === true)
        if (
          bound.connected &&
          openings.isCurrent(targetLifecycleEpoch) &&
          bound.handle === targetHandle &&
          result.send.accepted !== true
        ) {
          notifyWriteUnavailable()
        }
      })
      .catch((error) => {
        if (!openings.isCurrent(targetLifecycleEpoch) || bound.handle !== targetHandle) {
          return
        }
        if (runtimeTerminalErrorMessage(error).includes('terminal_not_writable')) {
          unconfirmedSends.noteFallbackAnswer(false)
          notifyWriteUnavailable()
        } else {
          handleRemoteTerminalError(error)
        }
      })
      .finally(() => {
        unconfirmedSends.endFallback()
      })
    return true
  }

  const inputBatcher = createRemoteRuntimePtyTextBatcher(
    REMOTE_TERMINAL_INPUT_FLUSH_MS,
    (text) => {
      if (!sendUnacknowledgedInput(text)) {
        holdUnsentInput(text)
      }
    },
    {
      // Why: without the ack journal an accepted write's separate RPC could overtake an immediate key.
      sendLeadingEdge: () =>
        // A hold replaying through sendInputNow must not re-enter its own queue.
        !recoveryInputHold.isHolding() &&
        bound.handle !== null &&
        streamLink.current(bound.handle)?.acknowledgesInput() === true
    }
  )

  function deferViewportForRecovery(claim: boolean): void {
    // Why: the replay sends the latest viewport; an older queued batch flushing after it would win.
    viewportBatcher.clear()
    recoveryDeferredViewport = claim ? 'claim' : (recoveryDeferredViewport ?? 'resize')
  }

  // Why before input: typing released at the ack must land at this viewer's grid, not a peer's.
  function replayRecoveryDeferredViewport(stream: RemoteRuntimeMultiplexedTerminal): void {
    const deferred = recoveryDeferredViewport
    recoveryDeferredViewport = null
    if (!deferred || !desiredViewport) {
      return
    }
    const { cols, rows } = desiredViewport
    if (deferred === 'claim' && isUnconfirmedClaim(stream, cols, rows)) {
      return
    }
    const sent =
      deferred === 'resize' ? stream.resize(cols, rows) : stream.claimViewport(cols, rows)
    if (!sent) {
      // Why: a failed write starts another recovery, whose stream must still carry this intent.
      deferViewportForRecovery(deferred === 'claim')
    } else if (deferred === 'claim') {
      unconfirmedClaim = { stream, cols, rows, sentAt: Date.now() }
    }
  }

  function sendViewportUpdate(cols: number, rows: number, claim = false): void {
    const targetHandle = bound.handle
    if (!bound.connected || !targetHandle) {
      return
    }
    if (inputBlocked()) {
      deferViewportForRecovery(claim)
      return
    }
    const stream = streamLink.current(targetHandle)
    if (claim && stream && isUnconfirmedClaim(stream, cols, rows)) {
      // Why: a reveal's resume and its layout observer each claim the same grid one frame apart.
      flushPendingClaimInput(stream)
      return
    }
    if (claim ? stream?.claimViewport(cols, rows) : stream?.resize(cols, rows)) {
      if (claim && stream) {
        unconfirmedClaim = { stream, cols, rows, sentAt: Date.now() }
        flushPendingClaimInput(stream)
      } else if (unconfirmedClaim && !isUnconfirmedClaim(unconfirmedClaim.stream, cols, rows)) {
        // Why: the host now holds a different grid, so a later claim of the old one is new again.
        unconfirmedClaim = null
      }
      return
    }
    if (claim) {
      pendingViewportClaim = true
    }
    void callRuntime('terminal.updateViewport', {
      terminal: targetHandle,
      client: { id: clientId, type: 'desktop' },
      viewport: { cols, rows },
      ...(claim ? { claim: true } : {})
    }).catch(() => {})
  }

  // The host answers a claim with a fit-override event; until then a repeat of the same grid is a no-op.
  let unconfirmedClaim: {
    stream: RemoteRuntimeMultiplexedTerminal
    cols: number
    rows: number
    sentAt: number
  } | null = null
  function isUnconfirmedClaim(
    stream: RemoteRuntimeMultiplexedTerminal,
    cols: number,
    rows: number
  ): boolean {
    return (
      unconfirmedClaim !== null &&
      unconfirmedClaim.stream === stream &&
      unconfirmedClaim.cols === cols &&
      unconfirmedClaim.rows === rows &&
      // Why bounded: a claim the host dropped must stay retryable by the next activity.
      Date.now() - unconfirmedClaim.sentAt < REMOTE_VIEWPORT_CLAIM_CONFIRM_WINDOW_MS
    )
  }

  const viewportBatcher = createRemoteRuntimeViewportBatcher(
    REMOTE_TERMINAL_VIEWPORT_FLUSH_MS,
    sendViewportUpdate
  )

  function rememberViewport(cols: number, rows: number): void {
    desiredViewport = { cols, rows }
  }

  function clearPublishedHandleWait(): void {
    stopWaitingForPublishedHandle?.()
    stopWaitingForPublishedHandle = null
    publishedHandleWaitEpoch = null
    stopWatchingHostRebind?.()
    stopWatchingHostRebind = null
  }

  function retireRemoteTerminalId(exitCode?: number): void {
    discardPendingInput()
    recovery.cancel()
    handleReplacement.reset()
    sameHandleFlaps.reset()
    bound.end()
    clearPublishedHandleWait()
    clearPendingViewportClaim()
    const stalePtyId = bound.ptyId
    shutdownOutput.unregister(stalePtyId)
    bound.forget()
    streamLink.close()
    streamLink.markUnavailable()
    emitRecoveryState()
    if (stalePtyId) {
      if (exitCode === undefined) {
        onPtyExit?.(stalePtyId)
      } else {
        onPtyExit?.(stalePtyId, exitCode)
      }
    }
  }

  // Only host-recorded exit settles restored panes; stale or PTY-less refusal proves no death and must preserve recovery (#31539).
  function retireIfHostRecordsExit(
    targetHandle: string,
    exitedPtyId: string | null,
    attempt = 0
  ): void {
    if (hostExitProbeHandle === targetHandle) {
      return
    }
    clearTimeout(hostExitProbeRetry)
    hostExitProbeHandle = targetHandle
    const probeLifecycle = openings.epoch
    const stillAsks = (): boolean =>
      !bound.destroyed &&
      !bound.ended &&
      openings.isCurrent(probeLifecycle) &&
      bound.handle === targetHandle
    // Why: an exit ends the pane only while it is still the pane's process, even under one handle.
    const stillHolds = (exited: RuntimeTerminalShow): boolean =>
      stillAsks() && sameWhenBothKnown(bound.incarnationId, exited.incarnationId)
    let rebindWatch = startHostRebindWatch()
    void (async () => {
      const { terminal } = await callRuntimeForRecovery<{ terminal?: RuntimeTerminalShow }>(
        'terminal.show',
        {
          terminal: targetHandle
        }
      )
      if (!terminal || !hostRecordsTerminalExit(terminal) || !stillHolds(terminal)) {
        return
      }
      if (
        !(await hostPaneStillHoldsExitedTerminal(targetHandle, terminal)) ||
        !stillHolds(terminal)
      ) {
        return
      }
      bound.namePty(bound.ptyId ?? exitedPtyId)
      const watch = rebindWatch
      rebindWatch = null
      retireWatchingForRebind(
        watch,
        hostRecordedExitCode(terminal),
        targetHandle,
        terminal.incarnationId ?? bound.incarnationId
      )
    })()
      .catch((error) => {
        const delayMs = REMOTE_RUNTIME_RECOVERY_DELAYS_MS[attempt]
        if (delayMs === undefined || !stillAsks() || !isRecoverablePaneBindingError(error)) {
          return
        }
        // Why: lost contact proves nothing, and a pane waiting for a replacement never asks again by itself.
        hostExitProbeRetry = setTimeout(() => {
          if (stillAsks()) {
            retireIfHostRecordsExit(targetHandle, exitedPtyId, attempt + 1)
          }
        }, delayMs)
      })
      .finally(() => {
        rebindWatch?.dispose()
        if (hostExitProbeHandle === targetHandle) {
          hostExitProbeHandle = null
        }
      })
  }

  // Why: the watch started before the exit probe, so a replacement published meanwhile still revives the pane.
  function retireWatchingForRebind(
    watch: HostRebindAfterExitWatch | null,
    exitCode: number | undefined,
    exitedHandle: string,
    exitedIncarnationId: string | null
  ): void {
    retireRemoteTerminalId(exitCode)
    if (watch && !bound.destroyed) {
      stopWatchingHostRebind = watch.dispose
      watch.arm(exitedHandle, exitedIncarnationId)
    } else {
      watch?.dispose()
    }
  }

  // Why: a restart's new process can land just after the probe read the old one's exit (#31968).
  function startHostRebindWatch(
    options: { surfaceRetired?: boolean } = {}
  ): HostRebindAfterExitWatch | null {
    if (bound.destroyed || !onHostReboundExitedPty || !worktreeId || !tabId || !leafId) {
      return null
    }
    if (!isWebTerminalSurfaceTabId(tabId)) {
      return null
    }
    const watchLifecycle = openings.epoch
    const environmentId = currentRuntimeEnvironmentId
    return watchHostRebindAfterExit(
      { environmentId, worktreeId, hostTabId: toHostSessionTabId(tabId), leafId },
      (nextHandle) => {
        stopWatchingHostRebind = null
        if (!bound.destroyed && bound.ended && openings.isCurrent(watchLifecycle)) {
          onHostReboundExitedPty(toRemoteRuntimePtyId(nextHandle, environmentId))
        }
      },
      options
    )
  }

  async function hostPaneStillHoldsExitedTerminal(
    targetHandle: string,
    exited: Pick<RuntimeTerminalShow, 'ptyId' | 'incarnationId'>
  ): Promise<boolean> {
    if (!tabId || !leafId || !worktreeId) {
      return true
    }
    const paneTabId = isWebTerminalSurfaceTabId(tabId) ? toHostSessionTabId(tabId) : tabId
    try {
      if (isWebTerminalSurfaceTabId(tabId)) {
        const { snapshot } = await listRemoteRuntimeSessionTabsAfterCurrentInFlight({
          environmentId: currentRuntimeEnvironmentId,
          worktreeId,
          load: async () => ({
            snapshot: await callRuntimeForRecovery<RuntimeMobileSessionTabsResult>(
              'session.tabs.list',
              {
                worktree: toRuntimeWorktreeSelector(worktreeId)
              }
            )
          })
        })
        // Why: a stopped surface the host still publishes is re-created on activation, not ended.
        const surfaces = hostPaneSurfaces(snapshot, paneTabId, leafId)
        if (surfaces.some((surface) => surface.terminal !== targetHandle)) {
          return false
        }
      }
      const resolved = await callRuntimeForRecovery<{ terminal?: RuntimeTerminalResolvePane }>(
        'terminal.resolvePane',
        { paneKey: `${paneTabId}:${leafId}`, worktreeId }
      )
      const pane = resolved.terminal
      return (
        pane?.handle === targetHandle &&
        sameWhenBothKnown(pane.ptyId, exited.ptyId) &&
        sameWhenBothKnown(pane.incarnationId, exited.incarnationId)
      )
    } catch (error) {
      // Why: the host's own pane registry answering "no such pane" means nothing replaced it.
      if (runtimeTerminalErrorMessage(error).includes('terminal_not_found')) {
        return true
      }
      throw error
    }
  }

  function rebindRemoteTerminalHandle(
    nextHandle: string,
    nextIncarnationId: string | null = null,
    replacedPtyId: string | null = bound.ptyId,
    // A handle published while the user's wake is in flight is the woken successor, however it arrives.
    wokeForUse = resubscribeWokeForUse
  ): void {
    clearPublishedHandleWait()
    const nextPtyId = toRemoteRuntimePtyId(nextHandle, currentRuntimeEnvironmentId)
    const changed =
      replacedPtyId !== nextPtyId ||
      (bound.incarnationId !== null &&
        nextIncarnationId !== null &&
        bound.incarnationId !== nextIncarnationId)
    // A newly learned stamp is not evidence that held typing belongs to another process.
    if (
      changed &&
      wokeForUse &&
      bound.handle &&
      bound.handle === sleptWakeHandle &&
      keepsTypingThroughWake()
    ) {
      heldInputRelease = null
      inputJournal.discard()
      recoveryInputHold.retarget(bound.handle, {
        handle: nextHandle,
        incarnationId: nextIncarnationId
      })
    } else if (changed) {
      discardPendingInput('replaced')
      opts.onTerminalReplaced?.()
    }

    clearUserWake()

    shutdownOutput.unregister(replacedPtyId)
    bound.bind(nextHandle)
    bound.learnIncarnation(nextIncarnationId)
    handleReplacement.reset()
    sameHandleFlaps.reset()
    shutdownOutput.register(bound.ptyId)
    streamLink.setReady(false)
    // Why: host handle rotation preserves the pane generation; only the store identity changes, not spawn/exit semantics.
    if (replacedPtyId && (changed || nextIncarnationId !== null)) {
      if (replacedPtyId !== bound.ptyId) {
        replaceFitOverridePtyId(replacedPtyId, bound.ptyId)
        replaceDriverPtyId(replacedPtyId, bound.ptyId)
      }
      if (nextIncarnationId) {
        onPtyRebind?.(bound.ptyId, replacedPtyId, nextIncarnationId)
      } else {
        onPtyRebind?.(bound.ptyId, replacedPtyId)
      }
    }
  }

  function waitForPublishedHostSessionHandle(hostTabId: string, previousHandle: string): void {
    if (!worktreeId) {
      return
    }
    clearPublishedHandleWait()
    stopWaitingForPublishedHandle = subscribeAcceptedWebSessionTerminalHandle(
      {
        environmentId: currentRuntimeEnvironmentId,
        worktreeId,
        hostTabId,
        leafId
      },
      (update) => {
        if (bound.destroyed || !bound.connected || bound.handle !== previousHandle) {
          clearPublishedHandleWait()
          return
        }
        if (!update.surfacePresent) {
          // Unpublished surfaces may reflect runtime restart; inventory absence alone cannot prove process exit.
          retireRemoteTerminalId(-1)
          return
        }
        if (noPtyPark && noPtyParkActive()) {
          if (!update.terminalHandle) {
            noPtyPark.sawPending = true
            return
          }
          if (update.terminalHandle === previousHandle) {
            // Why: snapshots republish on every sibling title or status change; only a re-minted surface
            // or a new process behind the handle is worth a check.
            if (
              noPtyPark.sawPending ||
              (update.incarnationId != null && update.incarnationId !== noPtyPark.incarnationId)
            ) {
              recovery.retryNow()
            }
            return
          }
          // Why: the replacement handle attaches below, so the parked retry must not fire over it.
          recovery.begin()
        }
        if (!update.terminalHandle) {
          return
        }
        if (update.terminalHandle === previousHandle) {
          if (streamLink.current(previousHandle)) {
            return
          }
          if (!autoRecoveryWindowSpent) {
            // Why: a published surface is the evidence a parked wait (not a scheduled backoff) is waiting for, unless it needs a replacement handle.
            if (
              recovery.currentPhase === 'recovering' &&
              handleReplacement.effective(previousHandle) !== 'require-replacement'
            ) {
              recovery.retryNow()
            }
            return
          }
          // After deadline, renewed surface publication permits one fenced-handle reattach per spent window, not one per snapshot.
          autoRecoveryWindowSpent = false
          const reattachEpoch = recovery.begin()
          clearPublishedHandleWait()
          const reusedPtyId = bound.ptyId
          void subscribeToHandle(reattachEpoch, true).catch((error) => {
            if (!recoverAfterSubscribeFailure(error, previousHandle, reusedPtyId)) {
              handleRemoteTerminalError(error)
            }
          })
          return
        }
        if (recovery.currentPhase === 'disconnected') {
          // Why: without a live epoch a failed resubscribe is swallowed as already-latched, leaving a pane with no handle and no way back.
          recovery.begin()
        }
        rebindRemoteTerminalHandle(update.terminalHandle)
        const reboundHandle = bound.handle
        const reboundPtyId = bound.ptyId
        void subscribeToHandle().catch((error) => {
          if (reboundHandle && !recoverAfterSubscribeFailure(error, reboundHandle, reboundPtyId)) {
            handleRemoteTerminalError(error)
          }
        })
      }
    )
  }

  // Why derived: any failure that replaces the parked retry ends the park without its own bookkeeping.
  function noPtyParkActive(): boolean {
    return noPtyPark?.handle === bound.handle && recovery.hasPendingRetry(noPtyPark.retry)
  }

  // Parks with no timer until the host publishes new evidence, the connection changes, or the user asks.
  function parkNoConnectedPty(refusedHandle: string): boolean {
    // Why web surfaces only: other panes have no publish feed to wake a timer-less park (#27178).
    if (
      bound.handle !== refusedHandle ||
      !tabId ||
      !isWebTerminalSurfaceTabId(tabId) ||
      !worktreeId
    ) {
      return false
    }
    const retry = (nextEpoch: number): void => {
      // Why: firing from a latched park opens a fresh window, so a publish during this check is not a post-deadline probe.
      autoRecoveryWindowSpent = false
      clearPublishedHandleWait()
      scheduleResubscribeAfterTransportClose(handleReplacement.effective(refusedHandle), nextEpoch)
    }
    // Why before parking: the park announces itself, and that state must already name its reason.
    noPtyPark = {
      handle: refusedHandle,
      incarnationId: bound.incarnationId,
      sawPending: false,
      retry
    }
    if (!recovery.parkRetryForExternalTrigger(recovery.currentEpoch, retry)) {
      noPtyPark = null
      return false
    }
    waitForPublishedHostSessionHandle(toHostSessionTabId(tabId), refusedHandle)
    return true
  }

  // Why the generation first: one refusal arrives as several frames, possibly before subscribe resolves;
  // fencing them keeps one refusal from counting twice or installing the refused stream.
  function handleStreamNoConnectedPty(refusedHandle: string, refusedPtyId: string | null): void {
    streamLink.fence()
    streamLink.close()
    const count = noPtyRefusal?.handle === refusedHandle ? noPtyRefusal.count + 1 : 1
    noPtyRefusal = { handle: refusedHandle, count }
    if (count < 2 || !parkNoConnectedPty(refusedHandle)) {
      // Host window mount timeouts prove no exit; back off and resubscribe so the host can mount the pane.
      scheduleResubscribeAfterBackoff()
    }
    retireIfHostRecordsExit(refusedHandle, refusedPtyId)
  }

  function handleRemoteTerminalError(error: unknown): void {
    const message = runtimeTerminalErrorMessage(error)
    if (message.includes(ownerChanged)) {
      void reconcilePaneOwner(desiredViewport ?? {})
      return
    }
    if (message === REMOTE_TERMINAL_SNAPSHOT_TOO_LARGE) {
      // Why: an oversized initial snapshot is skipped but live output keeps flowing — informational, not fatal.
      return
    }
    if (isRemoteTerminalStaleMessage(message)) {
      if (tabId && leafId && worktreeId) {
        // Why: reconnect can re-mint a pane handle while its host coordinates live; keep xterm state mounted while re-resolving.
        const refusedHandle = bound.handle
        streamLink.close()
        recoveryCause = 'stream-ended'
        scheduleResubscribeAfterTransportClose('require-replacement')
        if (refusedHandle) {
          retireIfHostRecordsExit(refusedHandle, bound.ptyId)
        }
      } else {
        // Unreplaced stale handles prove attachment loss, not process death.
        retireRemoteTerminalId(-1)
      }
      return
    }
    if (isRemoteTerminalGoneMessage(message)) {
      // Why: an explicit terminal-gone response is lifecycle evidence, unlike a replaceable stale handle seen during reconnect.
      retireRemoteTerminalId()
      return
    }
    if (message.includes('no_connected_pty')) {
      if (noPtyParkActive()) {
        // Why: a late RPC repeating the answer the pane is parked on must not restart the retry ladder.
        return
      }
      // Host window mount timeouts prove no exit; back off and resubscribe so the host can mount the pane.
      const refusedHandle = bound.handle
      streamLink.close()
      scheduleResubscribeAfterBackoff()
      if (refusedHandle) {
        retireIfHostRecordsExit(refusedHandle, bound.ptyId)
      }
      return
    }
    if (isSshSessionGoneError(message)) {
      // Only the HUB can recover expired SSH panes. Exclude live-owner mismatch: client-local fallback or bare expiry matching could resume a second agent on one transcript.
      recoverExpiredHostPane()
      return
    }
    const clientError = toRemoteRuntimeClientErrorLike(error)
    if (isRuntimeRpcQueueOverloadError(clientError)) {
      scheduleResubscribeAfterBackoff()
      return
    }
    if (isRecoverablePaneBindingError(error)) {
      // Why: a partition is attachment state, not a terminal failure; keep the red error surface for actionable fatal errors.
      scheduleResubscribeAfterTransportClose()
      return
    }
    bound.stopOpening()
    if (recovery.hasOwnerRefresh) {
      recovery.markDisconnected()
    }
    discardPendingInput()
    emitRecoveryState()
    shownErrors.show(message)
  }

  function recoverAfterSubscribeFailure(
    error: unknown,
    targetHandle: string,
    targetPtyId: string | null
  ): boolean {
    if (!bound.isConnectedTo(targetHandle, targetPtyId)) {
      return true
    }
    if (streamLink.handle !== targetHandle) {
      streamLink.close()
    }
    clearPendingViewportClaim()
    if (!isRecoverablePaneBindingError(error)) {
      return false
    }
    if (recovery.currentPhase === 'disconnected') {
      parkResubscribeAfterDeadline(targetHandle)
      return true
    }
    scheduleResubscribeAfterTransportClose()
    return true
  }

  // Late recoverable failure after deadline must leave a parked retry for online/resume, matching connect recovery (#9092).
  function parkResubscribeAfterDeadline(targetHandle: string): void {
    recovery.parkRetryAfterDeadline((nextEpoch) =>
      scheduleResubscribeAfterTransportClose(handleReplacement.effective(targetHandle), nextEpoch)
    )
  }

  // Re-resolve after loss because reminted handles can point stale closures at a different PTY (#7718).
  async function resubscribeAfterTransportClose(
    previousHandle: string,
    replacementPolicy: HostHandleReplacementPolicy,
    recoveryEpoch: number
  ): Promise<void> {
    if (tabId && isWebTerminalSurfaceTabId(tabId)) {
      const hostTabId = toHostSessionTabId(tabId)
      resubscribeWokeForUse = false
      let nextHandle = await waitForResubscribeHostSessionHandle(
        hostTabId,
        previousHandle,
        replacementPolicy,
        recoveryEpoch
      )
      const wokeForUse = resubscribeWokeForUse
      resubscribeWokeForUse = false
      if (bound.destroyed || !bound.connected || bound.handle !== previousHandle) {
        return
      }
      if (nextHandle && typeof nextHandle !== 'string') {
        const probeLifecycle = openings.epoch
        const isCurrentAttachment = (): boolean =>
          !bound.destroyed &&
          bound.connected &&
          bound.handle === previousHandle &&
          openings.isCurrent(probeLifecycle) &&
          recovery.ownsEpoch(recoveryEpoch)
        if (
          (await endRetiredHostSurface(nextHandle, previousHandle, false, isCurrentAttachment)) ||
          !isCurrentAttachment()
        ) {
          return
        }
        // Why: the host no longer confirms the retirement, so the pane's process is unknown again.
        nextHandle = undefined
      }
      const retryResubscribe = (nextEpoch: number): void => {
        // Why: a retry is a fresh attempt, not a repeated stale send, so it takes over this epoch's snapshot wait.
        clearPublishedHandleWait()
        scheduleResubscribeAfterTransportClose(
          bound.handle ? handleReplacement.effective(bound.handle) : 'reuse',
          nextEpoch
        )
      }
      if (!recovery.isCurrent(recoveryEpoch)) {
        if (nextHandle === undefined && recovery.ownsEpoch(recoveryEpoch)) {
          // Why: an attempt still in flight when the deadline latched must stay revivable by online/resume.
          recovery.parkRetryAfterDeadline(retryResubscribe)
        }
        return
      }
      if (nextHandle === undefined) {
        const effectivePolicy = handleReplacement.effective(previousHandle, replacementPolicy)
        if (effectivePolicy === 'require-replacement') {
          // Why: re-polling cannot mint a replacement for a stale handle; park for the host's published one or online/resume/reconnect.
          recovery.parkRetryForExternalTrigger(recoveryEpoch, retryResubscribe)
          return
        }
        // Unknown liveness needs scheduled backoff; healthy links may never emit online/resume to revive event-only parking (#27178).
        recovery.schedule(recoveryEpoch, retryResubscribe)
        return
      }
      if (!nextHandle) {
        // Retire attachment quietly on unpublished surface, preserving process-unknown tab state until authoritative snapshots settle it.
        retireRemoteTerminalId(-1)
        return
      }
      const effectivePolicy = handleReplacement.effective(previousHandle, replacementPolicy)
      // Why: a stale error can strengthen policy after inventory returns but before this continuation runs.
      if (effectivePolicy === 'require-replacement' && nextHandle === previousHandle) {
        return
      }
      if (nextHandle !== previousHandle) {
        rebindRemoteTerminalHandle(nextHandle, null, bound.ptyId, wokeForUse)
      }

      clearUserWake()

      clearPublishedHandleWait()
      await subscribeToHandle(
        recoveryEpoch,
        nextHandle === previousHandle && effectivePolicy === 'prefer-replacement'
      )
      return
    } else if (tabId && leafId && worktreeId) {
      const resolution = await resolvePersistedHostPane(callRuntimeForRecovery)
      const resolved = resolution.kind === 'resolved' ? resolution.terminal : null
      if (
        bound.destroyed ||
        !bound.connected ||
        bound.handle !== previousHandle ||
        !recovery.isCurrent(recoveryEpoch)
      ) {
        return
      }
      const effectivePolicy = handleReplacement.effective(previousHandle, replacementPolicy)
      if (
        !resolved ||
        (effectivePolicy === 'require-replacement' && resolved.handle === previousHandle)
      ) {
        // A failed pane resolution leaves process liveness unknown.
        retireRemoteTerminalId(-1)
        return
      }
      if (resolved.handle !== previousHandle) {
        adoptExecutionMetadata(resolved)
        rebindRemoteTerminalHandle(resolved.handle, resolved.incarnationId ?? null)
      }
      clearPublishedHandleWait()
      await subscribeToHandle(
        recoveryEpoch,
        resolved.handle === previousHandle && effectivePolicy === 'prefer-replacement'
      )
      return
    }
    clearPublishedHandleWait()
    await subscribeToHandle(recoveryEpoch)
  }

  function scheduleResubscribeAfterTransportClose(
    replacementPolicy: HostHandleReplacementPolicy = 'reuse',
    requestedRecoveryEpoch?: number
  ): void {
    if (bound.destroyed || !bound.connected || !bound.handle) {
      return
    }
    const recoveryWasActive = recovery.isActive
    const recoveryEpoch = requestedRecoveryEpoch ?? recovery.begin()
    if (!recovery.isCurrent(recoveryEpoch)) {
      return
    }
    if (!recoveryWasActive) {
      // Why: queued bytes never reached the dead stream, so they are known undelivered; hold them, never drop them.
      holdUnsentPendingInput()
      viewportBatcher.clear()
      clearPendingViewportClaim()
    }
    handleReplacement.strengthen(bound.handle, replacementPolicy)
    if (
      replacementPolicy === 'require-replacement' &&
      stopWaitingForPublishedHandle &&
      // Why: only the epoch that handed recovery to accepted snapshots is blocked; a newer epoch is a fresh attempt, not a repeated stale send.
      publishedHandleWaitEpoch === recoveryEpoch
    ) {
      return
    }
    if (resubscribeEpoch === recoveryEpoch) {
      // Why: concurrent stale errors belong to their own handle; don't carry an old handle's replacement requirement onto its successor.
      if (resubscribeRequestedHandle !== bound.handle) {
        resubscribeRequestedHandle = bound.handle
        resubscribeRequestedReplacementPolicy = replacementPolicy
      } else {
        resubscribeRequestedReplacementPolicy = stricterReplacementPolicy(
          resubscribeRequestedReplacementPolicy,
          replacementPolicy
        )
      }
      return
    }
    const resubscribeHandle = bound.handle
    clearPublishedHandleWait()
    if (tabId && isWebTerminalSurfaceTabId(tabId)) {
      // Why: subscribe before polling so a fresh host snapshot can't land in the gap between the inventory loop and its event-driven fallback.
      waitForPublishedHostSessionHandle(toHostSessionTabId(tabId), resubscribeHandle)
      publishedHandleWaitEpoch = recoveryEpoch
    }
    resubscribeEpoch = recoveryEpoch
    resubscribeRequestedHandle = null
    resubscribeRequestedReplacementPolicy = 'reuse'
    let retryScheduled = false
    void resubscribeAfterTransportClose(resubscribeHandle, replacementPolicy, recoveryEpoch)
      .catch((error) => {
        if (
          !bound.destroyed &&
          bound.connected &&
          bound.handle &&
          recovery.currentPhase === 'disconnected' &&
          recovery.ownsEpoch(recoveryEpoch) &&
          isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
        ) {
          parkResubscribeAfterDeadline(bound.handle)
          return
        }
        if (
          !bound.destroyed &&
          bound.connected &&
          bound.handle &&
          recovery.isCurrent(recoveryEpoch)
        ) {
          clearPendingViewportClaim()
          if (isRecoverablePaneBindingError(error)) {
            retryScheduled = recovery.schedule(recoveryEpoch, (nextEpoch) => {
              const currentReplacementPolicy = bound.handle
                ? handleReplacement.effective(bound.handle)
                : 'reuse'
              scheduleResubscribeAfterTransportClose(currentReplacementPolicy, nextEpoch)
            })
          } else {
            if (!runtimeTerminalErrorMessage(error).includes(ownerChanged)) {
              recovery.markDisconnected()
            }
            // The pane's card gives the reason; an error over it would outlive pairing again.
            if (isPairingRefusedError(error)) {
              return
            }
            // Central error routing preserves stale/gone/SSH-expired lifecycle handling; direct surfacing would bypass recovery.
            handleRemoteTerminalError(error)
          }
        }
      })
      .finally(() => {
        if (resubscribeEpoch !== recoveryEpoch) {
          return
        }
        resubscribeEpoch = null
        const pendingHandle = resubscribeRequestedHandle
        const pendingReplacementPolicy = resubscribeRequestedReplacementPolicy
        resubscribeRequestedHandle = null
        resubscribeRequestedReplacementPolicy = 'reuse'
        if (
          !retryScheduled &&
          recovery.isCurrent(recoveryEpoch) &&
          !stopWaitingForPublishedHandle &&
          pendingHandle &&
          pendingHandle === bound.handle &&
          !streamLink.current(pendingHandle)
        ) {
          scheduleResubscribeAfterTransportClose(pendingReplacementPolicy)
        }
      })
  }

  function scheduleResubscribeAfterBackoff(
    replacementPolicy: HostHandleReplacementPolicy = 'reuse',
    delayMs?: number
  ): void {
    if (bound.destroyed || !bound.connected || !bound.handle) {
      return
    }
    const recoveryWasActive = recovery.isActive
    const recoveryEpoch = recovery.begin()
    if (!recoveryWasActive) {
      holdUnsentPendingInput()
      viewportBatcher.clear()
      clearPendingViewportClaim()
    }
    recovery.schedule(
      recoveryEpoch,
      (nextEpoch) => {
        scheduleResubscribeAfterTransportClose(replacementPolicy, nextEpoch)
      },
      delayMs
    )
  }

  async function subscribeToHandle(
    expectedRecoveryEpoch?: number,
    sameHandleEndRecovery = false,
    takeMultiplexer = getRemoteRuntimeTerminalMultiplexer
  ): Promise<void> {
    if (!bound.handle) {
      return
    }
    const subscribedHandle = bound.handle
    const subscribedPtyId = bound.ptyId
    const opening = openings.mark()
    const generation = streamLink.nextGeneration()
    const recoveryEpoch =
      expectedRecoveryEpoch ?? (recovery.isActive ? recovery.currentEpoch : undefined)
    streamLink.setReady(false)
    let transportClosed = false
    let subscriptionAttached = false
    let subscriptionSnapshotHadContent = false
    // Why: the ack can arrive before subscribeTerminal resolves; install replays in that order.
    let installedStream: RemoteRuntimeMultiplexedTerminal | null = null
    // Why: viewport handed to subscribe; a resize during the round-trip falls back to the refresh-only one-shot RPC, replayed through the stream below once current.
    const subscribedViewport = desiredViewport
    const isCurrentSubscription = (): boolean =>
      !transportClosed &&
      streamLink.isCurrent(generation) &&
      openings.owns(opening) &&
      (recoveryEpoch === undefined ||
        recovery.isCurrent(recoveryEpoch) ||
        (subscriptionAttached && recovery.ownsEpoch(recoveryEpoch))) &&
      bound.isConnectedTo(subscribedHandle, subscribedPtyId)
    pairing.requireCurrentRevision()
    const nextStream = await takeMultiplexer(currentRuntimeEnvironmentId).subscribeTerminal({
      terminal: subscribedHandle,
      beforeSubscribe: pairing.requireCurrentRevision,
      client: { id: clientId, type: 'desktop' },
      viewport: subscribedViewport ?? undefined,
      inputSessionId: inputJournal.sessionId,
      reportsPaneVisibility: true,
      outputCadence: desiredOutputCadence,
      callbacks: {
        onData: (data, meta) => {
          if (isCurrentSubscription()) {
            if (subscribedPtyId && bufferPtyShutdownData(subscribedPtyId, data, meta)) {
              return
            }
            shutdownOutput.receive(data, meta)
          }
        },
        onSnapshot: (data, meta) => {
          if (meta?.mode2031Subscribed && isCurrentSubscription()) {
            openings.callbacks.onMode2031Subscribed?.()
          }
          // Why: an empty snapshot can still carry a pending mid-escape tail that must replay so the next live chunk completes it.
          if ((data || meta?.pendingEscapeTailAnsi) && isCurrentSubscription()) {
            // Why printable: a host model holding only mode/cursor bytes paints a cursor-only pane.
            subscriptionSnapshotHadContent ||= restoredSnapshotPaintsPrintableContent({ data })
            if (subscribedPtyId && bufferPtyShutdownReplayData(subscribedPtyId, data)) {
              return
            }
            outputProcessor.processData(data, openings.callbacks, snapshotReplayOptions(meta))
          }
        },
        onOutputPauseCapability: () => {
          if (isCurrentSubscription()) {
            openings.callbacks.onOutputPauseChanged?.(
              desiredOutputPaused,
              nextStream.setOutputPaused(desiredOutputPaused),
              nextStream.reportsPausedOutputDrops?.() === true
            )
          }
        },
        onPausedOutputDropped: () => {
          if (isCurrentSubscription()) {
            openings.callbacks.onPausedOutputDropped?.()
          }
        },
        onOutputGapRecovered: () => {
          if (isCurrentSubscription()) {
            openings.callbacks.onOutputGapRecovered?.()
          }
        },
        onSubscribeAcknowledged: (result) => {
          if (isCurrentSubscription()) {
            if (result && (!bound.incarnationId || result.incarnationId === bound.incarnationId)) {
              bound.learnIncarnation(result.incarnationId)
              try {
                opening.callbacks.onLaunchResult?.(result)
              } catch (error) {
                console.warn('Terminal launch result bookkeeping failed', error)
              }
            }
            if (!isCurrentSubscription()) {
              return
            }
            streamLink.openInput(generation)
            if (installedStream && streamLink.current(subscribedHandle) === installedStream) {
              replayRecoveryDeferredViewport(installedStream)
              if (!isCurrentSubscription()) {
                return
              }
            }
            releaseHeldInput()
          }
        },
        onSubscribed: () => {
          if (!isCurrentSubscription()) {
            return
          }
          if (installedStream) {
            // Why: hosts without a subscribed ack never reach the ack replay.
            replayRecoveryDeferredViewport(installedStream)
            // Why: a failed replay write closes the stream and begins recovery; marking healthy would cancel it.
            if (!isCurrentSubscription()) {
              return
            }
          }
          openings.callbacks.onOutputPauseChanged?.(
            desiredOutputPaused,
            nextStream.setOutputPaused(desiredOutputPaused),
            nextStream.reportsPausedOutputDrops?.() === true
          )
          if (!subscriptionAttached && sameHandleEndRecovery) {
            sameHandleFlaps.record(subscribedHandle)
          }
          subscriptionAttached = true

          forgetHostSleptTerminal(currentRuntimeEnvironmentId, subscribedHandle)

          streamLink.setReady(true)
          bound.stopOpening()
          markRecoveryHealthy({
            id: subscribedPtyId!,
            replay: '',
            isReattach: true,
            ...(bound.incarnationId ? { incarnationId: bound.incarnationId } : {})
          })
          handleReplacement.reset()
          emitRecoveryState()
          openings.callbacks.onConnect?.()
          // Imageless subscribe, including escape-only/oversized images, must pull retained history because idle/exited panes may emit no more bytes (#18464/#21208).
          if (
            !subscriptionSnapshotHadContent &&
            (expectedRecoveryEpoch !== undefined || !bound.isCreatedHere(subscribedHandle))
          ) {
            openings.callbacks.onStreamRecovered?.()
          }
          openings.callbacks.onStatus?.('shell')
          releaseHeldInput()
        },
        onEnd: (verdict, onChannel) => {
          if (!isCurrentSubscription()) {
            return
          }
          outputProcessor.clearAccumulatedState()
          if (verdict === 'unverifiable' || (tabId && isWebTerminalSurfaceTabId(tabId))) {
            streamLink.fence()
            streamLink.close()
            clearPendingViewportClaim()
            recoveryCause = 'stream-ended'
            if (verdict === 'exited' && onChannel) {
              // Why: retrying an exited terminal can't revive it; wait for the host to publish a new one.
              scheduleResubscribeAfterTransportClose('require-replacement')
              retireIfHostRecordsExit(subscribedHandle, subscribedPtyId)
              return
            }
            // Why: a legacy bare end or waiter failure proves only attachment loss; reuse the same handle, pacing flaps.
            const flapDelayMs = sameHandleFlaps.delayFor(subscribedHandle)
            if (flapDelayMs === null) {
              scheduleResubscribeAfterTransportClose('require-replacement')
            } else if (flapDelayMs > 0) {
              scheduleResubscribeAfterBackoff('prefer-replacement', flapDelayMs)
            } else {
              scheduleResubscribeAfterTransportClose('prefer-replacement')
            }
            return
          }
          recovery.cancel()
          shutdownOutput.unregister(subscribedPtyId)
          discardPendingInput()
          bound.end()
          bound.forget()
          streamLink.forget()
          streamLink.markUnavailable()
          clearPendingViewportClaim()
          emitRecoveryState()
          openings.callbacks.onExit?.(0)
          openings.callbacks.onDisconnect?.()
          if (subscribedPtyId) {
            onPtyExit?.(subscribedPtyId)
          }
        },
        onError: (message) => {
          if (!isCurrentSubscription()) {
            return
          }
          if (message.includes('no_connected_pty')) {
            handleStreamNoConnectedPty(subscribedHandle, subscribedPtyId)
          } else {
            handleRemoteTerminalError(message)
          }
        },
        onFitOverrideChanged: (event) => {
          // Why: desktop-fit answers our claim (its grid is the host's target, not ours); a hold means a peer owns it.
          if (event.mode !== 'desktop-fit') {
            unconfirmedClaim = null
          }
          if (isCurrentSubscription() && subscribedPtyId) {
            streamLink.noteGridHold(generation)
            setFitOverride(subscribedPtyId, event.mode, event.cols, event.rows)
          }
        },
        onDriverChanged: (driver) => {
          if (driver.kind === 'mobile') {
            unconfirmedClaim = null
          }
          if (isCurrentSubscription() && subscribedPtyId) {
            // Why: it follows the first grid report, which goes unheard when its size is still 0x0.
            streamLink.noteGridHold(generation)
            setDriverForPty(subscribedPtyId, driver)
          }
        },
        onWriteUnavailable: () => {
          if (isCurrentSubscription()) {
            // Without input acks the frame answers refused input, which the journal never held.
            if (bound.handle && streamLink.current(bound.handle)?.acknowledgesInput() !== true) {
              unconfirmedSends.noteFallbackAnswer(false)
            }
            notifyWriteUnavailable()
          }
        },
        onInputAck: (appliedSeq, kind) => {
          if (isCurrentSubscription()) {
            inputJournal.acknowledge(appliedSeq, kind)
          }
        },
        onTransportClose: ({ recoverable, retryWithBackoff, stalled, refusal }) => {
          const current = isCurrentSubscription()
          transportClosed = true
          if (!current) {
            return
          }
          // Why no cause for a backoff: a capacity refusal arrives over a healthy connection.
          recoveryCause = stalled ? 'stream-stalled' : retryWithBackoff ? null : 'connection'
          streamLink.forget()
          streamLink.setReady(false)
          sameHandleFlaps.reset()
          if (recoverable) {
            if (retryWithBackoff) {
              scheduleResubscribeAfterBackoff()
            } else {
              scheduleResubscribeAfterTransportClose()
            }
          } else {
            bound.stopOpening()
            discardPendingInput()
            recovery.cancel()
            streamLink.markUnavailable()
            emitRecoveryState()
            if (refusal) {
              shownErrors.show(refusal)
            }
          }
        }
      }
    })
    if (
      transportClosed ||
      !openings.owns(opening) ||
      !streamLink.isCurrent(generation) ||
      (recoveryEpoch !== undefined &&
        !(subscriptionAttached
          ? recovery.ownsEpoch(recoveryEpoch)
          : recovery.isCurrent(recoveryEpoch))) ||
      bound.destroyed ||
      !bound.connected ||
      bound.handle !== subscribedHandle ||
      bound.ptyId !== subscribedPtyId
    ) {
      nextStream.close()
      // Late subscribe success is discarded after deadline like failure; retain a parked retry for online/resume (#9092).
      if (
        !bound.destroyed &&
        bound.connected &&
        bound.handle === subscribedHandle &&
        recovery.currentPhase === 'disconnected' &&
        (recoveryEpoch === undefined || recovery.ownsEpoch(recoveryEpoch))
      ) {
        parkResubscribeAfterDeadline(subscribedHandle)
      }
      return
    }
    streamLink.install(nextStream, subscribedHandle)
    installedStream = nextStream
    // Why: focus may have moved during the subscribe round-trip.
    nextStream.setOutputCadence(desiredOutputCadence)
    streamLink.setReady(subscriptionAttached)
    if (subscriptionAttached) {
      handleReplacement.reset()
      markRecoveryHealthy()
    }
    // Why: a viewport change during the subscribe round-trip hit the no-op one-shot fallback; replay the latest viewport so the PTY isn't stuck at subscribe-time size.
    if (recoveryDeferredViewport) {
      // Why ack-gated: a host still resolving the PTY ignores viewport frames sent after Subscribe.
      if (streamLink.isInputOpenFor(generation) || subscriptionAttached) {
        replayRecoveryDeferredViewport(nextStream)
      }
    } else if (pendingViewportClaim && desiredViewport) {
      if (!isUnconfirmedClaim(nextStream, desiredViewport.cols, desiredViewport.rows)) {
        nextStream.claimViewport(desiredViewport.cols, desiredViewport.rows)
        unconfirmedClaim = { stream: nextStream, ...desiredViewport, sentAt: Date.now() }
      }
    } else if (
      desiredViewport &&
      (desiredViewport.cols !== subscribedViewport?.cols ||
        desiredViewport.rows !== subscribedViewport?.rows)
    ) {
      nextStream.resize(desiredViewport.cols, desiredViewport.rows)
    }
    // Why: a live claim may already have cleared the flag, so drain on every install.
    flushPendingClaimInput(nextStream)
    releaseHeldInput()
  }

  // Replayed attach stays in its retry epoch; cancelling would restart the ladder and prevent deadline expiry (#18495).
  function attachPane(options: Parameters<PtyTransport['attach']>[0], replay: boolean): void {
    const attachLifecycleEpoch = openings.beginAttach()
    const generation = openings.attachNumber
    cancelTerminalCreateRetryWait()
    if (!replay) {
      recovery.cancel()
    }
    handleReplacement.reset()
    sameHandleFlaps.reset()
    clearPublishedHandleWait()
    openings.acceptAttach(options)
    bound.startOpening()
    emitRecoveryState(true)
    const previousHandle = bound.handle
    const previousPtyId = bound.ptyId
    const nextHandle = getRemoteRuntimeTerminalHandle(options.existingPtyId)
    if (previousHandle && previousHandle !== nextHandle) {
      // Why: debounced input is scoped by the current terminal handle at flush time.
      inputBatcher.clear()
      discardPendingInput()
    }
    const persistedEnvironmentId = getRemoteRuntimePtyEnvironmentId(options.existingPtyId)
    bound.nameHandle(nextHandle)
    shutdownOutput.unregister(previousPtyId)
    bound.goOffline()
    bound.namePty(null)
    clearPendingViewportClaim()
    streamLink.close()
    if (!nextHandle) {
      // Why: an empty parsed handle ('remote:') is falsy but not null; shouldHoldInput keys on null.
      bound.nameHandle(null)
      bound.stopOpening()
      emitRecoveryState()
      shownErrors.show('Remote runtime terminal id is invalid.')
      return
    }
    const persistedHandle = nextHandle
    void (async () => {
      const adoptPersistedHandle = () =>
        adoptResolvedHostPane(
          {
            handle: persistedHandle,
            tabId: tabId ?? '',
            leafId: leafId ?? '',
            ptyId: null,
            worktreeId
          },
          options,
          false,
          generation
        )
      if (isWebTerminalSurfaceTabId(tabId ?? '')) {
        await attachHostSessionMirror(options, false, generation, attachLifecycleEpoch)
        return
      }
      if (!tabId || !leafId || !worktreeId) {
        await adoptPersistedHandle()
        return
      }
      const resolution = await resolvePersistedHostPane()
      if (!openings.isCurrentAttach(generation) || bound.destroyed) {
        return
      }
      if (resolution.kind === 'resolved') {
        await adoptResolvedHostPane(resolution.terminal, options, false, generation)
        return
      }
      if (resolvePaneUnavailable && persistedEnvironmentId === currentRuntimeEnvironmentId) {
        await adoptPersistedHandle()
        return
      }
      shownErrors.show('Remote terminal was closed.')
      if (resolution.kind === 'absent') {
        // Host registry can be rebuilding after restart; report host loss without declaring terminal closure (#21344).
        bound.namePty(options.existingPtyId)
        retireRemoteTerminalId(-1)
        return
      }
      // Why: a host that cannot resolve this pane gives no later answer to wait for; settle offline.
      bound.stopOpening()
      emitRecoveryState()
    })().catch(async (error) => {
      if (
        !openings.isCurrentAttach(generation) ||
        !openings.isCurrent(attachLifecycleEpoch) ||
        bound.destroyed
      ) {
        return
      }
      if (runtimeTerminalErrorMessage(error).includes(ownerChanged)) {
        await reconcilePaneOwner(options, attachLifecycleEpoch)
        return
      }
      clearPendingViewportClaim()
      if (isPairingRefusedError(error)) {
        stopConnectOnPairingRefusal()
        return
      }
      if (!bound.connected && isRetryableUnboundAttachError(error)) {
        // No handle means resubscribe cannot own retry; replay attach instead of latching connecting with nothing armed (#18495).
        bound.stopOpening()
        setAwaitingSshSignIn(isSshSignInPendingTerminalError(runtimeTerminalErrorMessage(error)))
        scheduleConnectRetryAfterRecoverableFailure()
        if (bound.handle && isRemoteTerminalStaleMessage(runtimeTerminalErrorMessage(error))) {
          retireIfHostRecordsExit(bound.handle, bound.ptyId ?? options.existingPtyId ?? null)
        }
        return
      }
      recovery.cancel()
      handleRemoteTerminalError(error)
    })
  }

  function sendInputNow(data: string): boolean {
    if (!bound.connected || !bound.handle || inputBlocked()) {
      return false
    }
    if (!data) {
      return true
    }
    // Why: literal LF bytes from paste/programmatic input must survive; callers use \r or the enter flag for semantic Enter.
    return inputBatcher.push(data)
  }

  function sendInputImmediateNow(data: string, flagQueryReply = true): boolean {
    const targetHandle = bound.handle
    const targetLifecycleEpoch = openings.epoch
    if (!bound.connected || !targetHandle || inputBlocked()) {
      return false
    }
    if (!data) {
      return true
    }
    // Why: wait behind async validation, but keep the reply as its own host-classifiable write.
    if (inputBatcher.hasPendingValidation()) {
      inputBatcher.enqueueAfterValidation(() => {
        if (
          !bound.connected ||
          !openings.isCurrent(targetLifecycleEpoch) ||
          bound.handle !== targetHandle ||
          inputBlocked()
        ) {
          return
        }
        const pending = inputBatcher.takePending()
        if (pending) {
          sendUnacknowledgedInput(pending)
        }
        sendUnacknowledgedInput(data, true, flagQueryReply)
      })
      return true
    }
    const pending = inputBatcher.takePending()
    if (pending && !sendUnacknowledgedInput(pending)) {
      return false
    }
    return sendUnacknowledgedInput(data, true, flagQueryReply)
  }

  // Why: typing on a restored screen reaches its original terminal only, never a fresh create.
  async function connectHoldingRestoredInput(
    options: Parameters<PtyTransport['connect']>[0],
    replay = false
  ): Promise<PtyConnectResult | undefined> {
    if (!replay) {
      settleSignInConnectWait()
      reopened ||= recovery.currentPhase !== 'idle'
    }
    // Why: a brand-new pane shows no old screen, so its typing belongs to the terminal it creates.
    const newTerminal =
      !options.sessionId && isFirstConnect && opts.keepTypeAheadForNewTerminal?.('connect') === true
    // Why: a slept pane the server names no terminal for still wakes into its own; typing goes to that terminal.
    const wake =
      !options.sessionId && opts.keepTypeAheadThroughWake?.() === true && keepsTypingThroughWake()
    isFirstConnect = false
    const expected =
      newTerminal || wake
        ? recoveryInputHold.expectNewTerminal()
        : recoveryInputHold.expect(restoredInputEndpoint(options.sessionId))
    bindExpectation = wake ? { expectation: expected, wake: true } : null
    let result: PtyConnectResult | undefined
    try {
      result = await connectPane(options)
    } finally {
      const boundHandle = bound.handle !== null && !bound.destroyed ? bound.handle : null
      // Why a genuine create only: an adopted or cold-restored terminal is not the one typed into.
      const createdFresh = Boolean(result && !result.isReattach && !result.coldRestore)
      recoveryInputHold.settleExpectation(
        expected,
        boundHandle !== null,
        // Startup work, or replayed history, that appeared since mount must not run behind typing.
        boundHandle &&
          createdFresh &&
          opts.releasePreconnectInput?.() !== false &&
          opts.keepTypeAheadForNewTerminal?.('bind') === true
          ? bound.endpoint(boundHandle)
          : null
      )
      if (bound.handle && recoveryInputHold.isHolding()) {
        releaseHeldInput()
      }
    }
    const retryOwned =
      !bound.destroyed && (recovery.isActive || recovery.currentPhase === 'disconnected')
    if (
      !replay &&
      result === undefined &&
      retryOwned &&
      awaitingSshSignIn &&
      openings.lastConnect === options
    ) {
      signInConnectWait ??= Promise.withResolvers()
      return signInConnectWait.promise
    }
    return result
  }

  async function connectPane(
    options: Parameters<PtyTransport['connect']>[0]
  ): Promise<PtyConnectResult | undefined> {
    cancelTerminalCreateRetryWait()
    if (recovery.hasOwnerRefresh) {
      recovery.cancel()
    }
    const connectLifecycleEpoch = openings.beginConnect(options)
    const createEnvironmentId = currentRuntimeEnvironmentId
    handleReplacement.reset()
    sameHandleFlaps.reset()
    bound.startOpening()
    emitRecoveryState(true)
    if (bound.destroyed || !worktreeId) {
      return
    }

    let prewarmed: ReturnType<typeof prewarmRemoteRuntimeTerminalMultiplexer> | undefined
    try {
      pairing.requireCurrentRevision()
      if (isWebTerminalSurfaceTabId(tabId ?? '')) {
        // Commit tab/layout reattach ownership before publishing replacement as a fresh spawn.
        return await attachHostSessionMirror(
          options,
          !options.sessionId,
          undefined,
          connectLifecycleEpoch
        )
      }

      if (recovery.currentPhase !== 'idle' && onRelayedHost()) {
        // Why: the launch's own capability probes are untagged, so prove the host is up before any runs.
        await callRuntime('status.get', undefined, 5_000)
        if (bound.destroyed || !openings.isCurrent(connectLifecycleEpoch)) {
          return
        }
      }

      // Why: every path below subscribes after its host RPCs; opening the stream alongside saves a round trip.
      prewarmed = prewarmRemoteRuntimeTerminalMultiplexer(createEnvironmentId)

      if (options.sessionId && !getRemoteRuntimeTerminalHandle(options.sessionId)) {
        // Why: a HUB session persists host-native PTY ids; resolve its pane handle without exposing that SSH identity as a client transport id.
        const resolution = await resolvePersistedHostPane()
        if (resolution.kind === 'resolved') {
          return await adoptResolvedHostPane(
            resolution.terminal,
            options,
            true,
            undefined,
            undefined,
            prewarmed.take
          )
        }
      }

      const commandToSend = options.command ?? command
      const startupCommandDeliveryToSend = options.startupCommandDelivery ?? startupCommandDelivery
      const envToSend = options.env ?? env
      const envToDeleteToSend = options.envToDelete ?? envToDelete
      const launchConfigToSend = options.launchConfig ?? launchConfig
      const resumeProviderSessionToSend = options.resumeProviderSession ?? resumeProviderSession
      const launchTokenToSend = options.launchToken ?? launchToken
      const launchAgentToSend = options.launchAgent ?? launchAgent
      const restoreSpawnIntent = resumeProviderSessionToSend ? options.resumeSpawnIntent : undefined
      const wantsSavedOrigin = (options.resumeOrigin ?? resumeOrigin) === 'saved'
      const probeSavedOrigin = wantsSavedOrigin && !savedOriginOptions
      // Why only for a restore: an extra await would reorder every plain create against destroy.
      const resolvedRestoreCaps =
        restoreSpawnIntent || probeSavedOrigin
          ? await remoteRestoreCapabilityParams(
              createEnvironmentId,
              restoreSpawnIntent,
              probeSavedOrigin
            )
          : null
      if (probeSavedOrigin && resolvedRestoreCaps) {
        savedOriginOptions = Promise.resolve(resolvedRestoreCaps.originOptions)
      }
      if (restoreSpawnIntent && (bound.destroyed || !openings.isCurrent(connectLifecycleEpoch))) {
        return
      }
      const spawnIntentParams = resolvedRestoreCaps?.spawnIntentParams ?? {}
      const originOptions = probeSavedOrigin
        ? resolvedRestoreCaps!.originOptions
        : wantsSavedOrigin
          ? await savedOriginOptions!
          : {}
      const sectionTrustOptions = opts.trustWorktreeId
        ? await trustOptions(createEnvironmentId)
        : {}
      const legacyCreateParams = {
        ...sectionTrustOptions,
        worktree: toRuntimeTerminalWorktreeSelector(worktreeId),
        clientMutationId: terminalCreateMutationId,
        ...(commandToSend !== undefined ? { command: commandToSend } : {}),
        ...(startupCommandDeliveryToSend !== undefined
          ? { startupCommandDelivery: startupCommandDeliveryToSend }
          : {}),
        ...(envToSend !== undefined ? { env: envToSend } : {}),
        ...(envToDeleteToSend !== undefined ? { envToDelete: envToDeleteToSend } : {}),
        ...(launchConfigToSend !== undefined ? { launchConfig: launchConfigToSend } : {}),
        ...(resumeProviderSessionToSend !== undefined
          ? { resumeProviderSession: resumeProviderSessionToSend }
          : {}),
        ...originOptions,
        ...(launchTokenToSend !== undefined ? { launchToken: launchTokenToSend } : {}),
        ...(launchAgentToSend !== undefined ? { launchAgent: launchAgentToSend } : {}),
        ...(REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE && opts.shellOverride
          ? { shell: opts.shellOverride }
          : {}),
        ...spawnIntentParams,
        ...terminalCreateThemeParams(terminalColorQueryReplies),
        ...(terminalKittyKeyboardProtocol === true ? { terminalKittyKeyboardProtocol: true } : {}),
        tabId,
        leafId,
        focus: false,
        // Why: transport backs an already-mounted pane; activation is local state, not permission for remote UI reveal.
        presentation: 'background' as const,
        ...(activate === true ? { activate: true } : {})
      }
      const freshLaunch = !resumeProviderSessionToSend ? opts.freshAgentLaunch : undefined
      const promptStatus = freshLaunch
        ? lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(createEnvironmentId))
        : null
      const promptPlatform = executionHost.platform ?? promptStatus?.hostPlatform
      let promptPlan =
        freshLaunch && launchAgentToSend
          ? planHostedAgentPrompt(
              launchAgentToSend,
              freshLaunch.prompt,
              freshLaunch.promptDelivery,
              {
                ...hostedAgentPromptHostFacts(promptPlatform, promptStatus?.terminalWindowsShell),
                submitFollowup: true
              }
            )
          : undefined
      const legacyCreate = async (epoch = connectLifecycleEpoch) => {
        const fallback = freshLaunch?.legacy?.()
        const plan = fallback?.startupPlan
        if (plan && freshLaunch?.recovery) {
          Object.assign(legacyCreateParams, {
            command: plan.launchCommand,
            env: plan.env,
            launchConfig: plan.launchConfig,
            startupCommandDelivery: plan.startupCommandDelivery
          })
        }
        const result = await createWithUnknownOutcomeRecovery(
          'terminal',
          (timeoutMs, reconcileExisting) =>
            callRuntimeForEnvironment<{ terminal: RuntimeTerminalCreate }>(
              createEnvironmentId,
              'terminal.create',
              {
                ...legacyCreateParams,
                ...(reconcileExisting ? { reconcileExisting: true } : {})
              },
              timeoutMs
            ),
          createEnvironmentId,
          epoch
        )
        if (fallback) {
          promptPlan = fallback
        }
        return result
      }
      const hostAuthorityCreate = async (epoch = connectLifecycleEpoch) => {
        const launchOptions = await agentSessionLaunchOptions(
          createEnvironmentId,
          launchConfigToSend
        )
        const freshInputs =
          freshLaunch && launchAgentToSend
            ? await pairedAgentLaunchInputs({
                ...freshLaunch,
                ...(await agentSessionCreateCapabilities(createEnvironmentId)),
                environmentId: createEnvironmentId,
                agent: launchAgentToSend
              })
            : undefined
        const prepared = freshInputs && 'preparedAgentCommand' in freshInputs
        if (prepared && freshLaunch?.recovery) {
          return legacyCreate(epoch)
        }
        // Older hosts keep their existing pane request when these inputs require preparation.
        const composed = freshInputs && !prepared ? freshInputs : undefined
        const promptRequest =
          composed && promptPlan && freshLaunch
            ? hostedAgentPromptRequest(promptPlan, freshLaunch.prompt, freshLaunch.promptDelivery)
            : {
                ...(agentPrompt ? { prompt: agentPrompt } : {}),
                ...(agentPromptDelivery ? { promptDelivery: agentPromptDelivery } : {})
              }

        const ensureProviderSession = resumeProviderSessionToSend
          ? await agentProviderSessionForHostEnsure(
              createEnvironmentId,
              resumeProviderSessionToSend
            )
          : undefined
        const sourcePaneOptions =
          ensureProviderSession && originOptions.resumeOrigin && resumeSourcePaneKey
            ? await restoreSourcePaneOptions(createEnvironmentId, resumeSourcePaneKey)
            : {}
        const result = await createWithUnknownOutcomeRecovery(
          'agent-session',
          (timeoutMs) =>
            ensureProviderSession
              ? callRuntimeForEnvironment<RuntimeEnsureAgentSessionResult>(
                  createEnvironmentId,
                  'terminal.ensureAgentSession',
                  {
                    kind: 'explicit',
                    ...launchOptions,
                    ...originOptions,
                    ...sourcePaneOptions,
                    worktree: toRuntimeTerminalWorktreeSelector(worktreeId),
                    agent: launchAgentToSend!,
                    providerSession: ensureProviderSession,
                    ...(launchConfigToSend?.ompResumeFilePath
                      ? { ompResumeFilePath: launchConfigToSend.ompResumeFilePath }
                      : {}),
                    ...(agentArgsOverride !== undefined ? { agentArgs: agentArgsOverride } : {}),
                    ...(agentLaunchPreferences
                      ? { launchPreferences: agentLaunchPreferences }
                      : {}),
                    placement: { tabId, leafId },
                    presentation: 'background',
                    ...spawnIntentParams
                  },
                  timeoutMs
                )
              : callRuntimeForEnvironment<RuntimeCreateAgentSessionResult>(
                  createEnvironmentId,
                  'terminal.createAgentSession',
                  withAgentSessionCreateOperationId(
                    {
                      ...launchOptions,
                      ...sectionTrustOptions,
                      ...(opts.trustWorktreeId && opts.cwd ? { startupCwd: opts.cwd } : {}),
                      worktree: toRuntimeTerminalWorktreeSelector(worktreeId),
                      agent: launchAgentToSend!,
                      ...(composed
                        ? {
                            ...agentSessionCreateRequest({
                              worktreeId,
                              agent: launchAgentToSend!,
                              ...composed,
                              ...promptRequest
                            })
                          }
                        : promptRequest),
                      ...(!composed && agentArgsOverride !== undefined
                        ? { agentArgs: agentArgsOverride }
                        : {}),
                      ...(!composed && agentLaunchPreferences
                        ? { launchPreferences: agentLaunchPreferences }
                        : {}),
                      placement: { tabId, leafId },
                      presentation: 'background'
                    },
                    agentCreateOperation.clientOperationId
                  ),
                  timeoutMs
                ),
          createEnvironmentId,
          epoch
        )
        if (prepared && freshLaunch && !promptRequest.prompt) {
          promptPlan = {
            startupPlan: null,
            pasteDraftAfterLaunch: freshLaunch.prompt || null,
            submitPastedPrompt: freshLaunch.promptDelivery !== 'draft'
          }
        }
        return result
      }
      const resumeHostAuthorityCapability = resumeProviderSessionToSend
        ? agentResumeHostAuthorityCapability(launchAgentToSend)
        : undefined
      const created = replayLaunch
        ? await replayLaunch(connectLifecycleEpoch)
        : launchAgentToSend
          ? agentSessionRequiresHostAuthorityReplay
            ? await hostAuthorityCreate()
            : await runRemoteAgentSessionLaunch<RemoteAgentSessionLaunchResult | null>({
                environmentId: createEnvironmentId,
                hostAuthority: () => {
                  replayLaunch = hostAuthorityCreate
                  return hostAuthorityCreate()
                },
                ...(resumeHostAuthorityCapability
                  ? { hostAuthorityCapability: resumeHostAuthorityCapability }
                  : {}),
                legacy: () => {
                  replayLaunch = legacyCreate
                  return legacyCreate()
                }
              })
          : await (replayLaunch = legacyCreate)()
      if (!created || !pairing.isCurrent()) {
        if (!bound.destroyed && openings.isCurrent(connectLifecycleEpoch)) {
          bound.stopOpening()
          recovery.markDisconnected()
        }
        return
      }
      const createdTerminal = created.terminal
      adoptExecutionMetadata(createdTerminal)
      if (created.disposition !== undefined && tabId && createdTerminal.tabId) {
        recordWebAgentSessionHandoff({
          environmentId: createEnvironmentId,
          worktreeId,
          provisionalTabId: tabId,
          hostTabId: createdTerminal.tabId,
          hostTerminalHandle: createdTerminal.handle
        })
        // Snapshot parity must not delay attachment to a terminal the host already created.
        void refreshWebRuntimeSessionTabsSnapshot(createEnvironmentId, worktreeId, {
          expectedEnvironmentPairingRevision: getRuntimeEnvironmentRevision(createEnvironmentId),
          acceptCurrentSnapshot: true,
          confirmAgentSessionHandoff: {
            provisionalTabId: tabId,
            hostTabId: createdTerminal.tabId,
            hostTerminalHandle: createdTerminal.handle
          }
        })
      }
      if (freshLaunch && promptPlan && launchAgentToSend) {
        const deliveryTabId =
          created.disposition !== undefined && createdTerminal.tabId
            ? toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(createdTerminal.tabId))
            : tabId
        const deliveryAccepted =
          !launchTokenToSend ||
          !deliveryTabId ||
          beginAgentStartupDeliveryAttempt({
            worktreeId,
            tabId: deliveryTabId,
            launchToken: launchTokenToSend
          })
        if (deliveryAccepted) {
          void deliverCreatedWebRuntimeAgentSessionPrompt(
            { outcome: { status: 'created' }, hostTabId: createdTerminal.tabId },
            {
              agent: launchAgentToSend,
              rendererTabId: deliveryTabId,
              ...hostedAgentPromptDelivery(
                promptPlan,
                freshLaunch.prompt,
                freshLaunch.promptDelivery
              ),
              launchPty: Promise.resolve(
                toRemoteRuntimePtyId(createdTerminal.handle, createEnvironmentId)
              ),
              beforePaste: () =>
                !bound.destroyed &&
                bound.connected &&
                openings.isCurrent(connectLifecycleEpoch) &&
                bound.handle === createdTerminal.handle
            }
          )
            .catch(() => false)
            .then(async (promptDelivered) => {
              const { completeWebHostAgentLaunch } =
                await import('@/lib/agent-session/launch/new-tab/web-host-agent-launch-completion')
              completeWebHostAgentLaunch({
                agent: launchAgentToSend,
                worktreeId,
                activate: false,
                prompt: freshLaunch.prompt,
                submitFollowup: true,
                hostTabId: createdTerminal.tabId,
                outcome: { status: 'created' },
                promptDelivered,
                legacyPreparationCancelled: false,
                failureMessage: ''
              })
            })
        }
      }
      if (bound.destroyed || !openings.isCurrent(connectLifecycleEpoch)) {
        if (
          !hostSnapshotOwnsLaunch(created, createEnvironmentId) &&
          (createdTerminal.handle !== bound.handle ||
            createEnvironmentId !== currentRuntimeEnvironmentId)
        ) {
          await closeRemoteTerminal(createdTerminal.handle, createEnvironmentId)
        }
        return
      }
      bound.nameHandle(createdTerminal.handle)

      if (createdTerminal.isReattach === true) {
        openings.callbacks.onReattachDetermined?.()
      }
      bound.bindPty()
      shutdownOutput.register(bound.ptyId)
      bound.goLive()
      desiredViewport = {
        cols: options.cols ?? 80,
        rows: options.rows ?? 24
      }
      if (createdTerminal.isReattach !== true) {
        bound.noteCreated()
        onPtySpawn?.(bound.ptyId)
      }
      emitRecoveryState()

      try {
        await subscribeToHandle(undefined, false, prewarmed.take)
      } catch (error) {
        if (!recoverAfterSubscribeFailure(error, bound.handle, bound.ptyId)) {
          throw error
        }
      }
      if (bound.destroyed || !bound.connected || !bound.ptyId) {
        return
      }

      return {
        ...terminalLaunchFacts(createdTerminal),
        ...(createdTerminal.isReattach !== true && createdTerminal.coldRestore
          ? { coldRestore: createdTerminal.coldRestore }
          : {}),
        id: bound.ptyId,
        replay: '',
        ...(bound.incarnationId ? { incarnationId: bound.incarnationId } : {}),
        ...(createdTerminal.isReattach === true ? { isReattach: true } : {})
      } satisfies PtyConnectResult
    } catch (error) {
      if (!bound.destroyed && openings.isCurrent(connectLifecycleEpoch)) {
        bound.stopOpening()
        const message = runtimeTerminalErrorMessage(error)
        if (message.includes(ownerChanged)) {
          return await reconcilePaneOwner(options, connectLifecycleEpoch)
        }
        const deferral = readTerminalSpawnDeferral(error)
        if (isPairingRefusedError(error)) {
          stopConnectOnPairingRefusal()
        } else if (deferral) {
          // A deferred create never ran; drop the cached closure so a later reveal sends fresh spawnIntent.
          replayLaunch = undefined
          recovery.cancel()
          emitRecoveryState()
          openings.callbacks.onSpawnDeferred?.(deferral)
        } else if (isRemoteTerminalGoneMessage(message)) {
          recovery.cancel()
          handleRemoteTerminalError(error)
        } else if (isSshSignInPendingTerminalError(message)) {
          // Pre-dispatch sign-in refusal created nothing; control-ready revival may safely replay create (#31942).
          setAwaitingSshSignIn(true)
          scheduleConnectRetryAfterRecoverableFailure()
        } else if (isRecoverablePaneBindingError(error)) {
          setAwaitingSshSignIn(false)
          scheduleConnectRetryAfterRecoverableFailure()
        } else {
          recovery.cancel()
          emitRecoveryState()
          shownErrors.show(message)
        }
      }
      return undefined
    } finally {
      // A subscribed stream keeps the connection; only an abandoned warm-up closes it.
      prewarmed?.release()
    }
  }

  const transport: PtyTransport = {
    connect: connectHoldingRestoredInput,

    attach(options) {
      settleSignInConnectWait()
      // Why: like the local attach, keys typed before it reach the terminal this pane names, never another.
      const expectation = recoveryInputHold.expect(
        opts.bufferInputUntilConnect && opts.releasePreconnectInput?.() !== false
          ? restoredInputEndpoint(options.existingPtyId)
          : null
      )
      // Settled at bind: unsettled, a mismatched release re-arms the hold and swallows all later typing.
      bindExpectation = { expectation, wake: false }
      // Keep an owned copy so a resize during host resolution updates the initial subscription.
      attachPane({ ...options }, false)
    },

    disconnect() {
      settleSignInConnectWait()
      bindExpectation = null

      clearUserWake()

      openings.leave()
      discardPendingInput()
      cancelTerminalCreateRetryWait()
      recovery.cancel()
      handleReplacement.reset()
      sameHandleFlaps.reset()
      clearPublishedHandleWait()
      inputBatcher.flush()
      inputBatcher.clear()
      // Why again: the flush journals its keys, and no ack can reach a pane that has left.
      inputJournal.discard()
      viewportBatcher.flush()
      outputProcessor.clearAccumulatedState()
      if (!bound.connected && !bound.handle) {
        return
      }
      bound.end()
      clearPendingViewportClaim()
      const id = bound.ptyId
      shutdownOutput.unregister(id)
      streamLink.close()
      streamLink.markUnavailable()
      bound.forget()
      emitRecoveryState()
      openings.callbacks.onDisconnect?.()
      if (id) {
        // Disconnect closes only this viewer stream; the host PTY may live, so its exit is unverifiable.
        onPtyExit?.(id, -1)
      }
    },

    detach() {
      pairing.dispose()
      // Drop the processor gauge before detach callbacks/batcher flush can throw; the successor already owns the PTY.
      outputProcessor.disposePendingSideEffectGauge()
      settleSignInConnectWait()
      bindExpectation = null

      clearUserWake()

      openings.leave()
      discardPendingInput()
      cancelTerminalCreateRetryWait()
      recovery.cancel()
      handleReplacement.reset()
      sameHandleFlaps.reset()
      clearPublishedHandleWait()
      inputBatcher.flush()
      inputBatcher.clear()
      // Why again: the flush journals its keys, and no ack can reach a pane that has left.
      inputJournal.discard()
      viewportBatcher.flush()
      outputProcessor.clearAccumulatedState()
      shutdownOutput.unregister(bound.ptyId)
      bound.goOffline()
      bound.stopOpening()
      clearPendingViewportClaim()
      streamLink.close()
      streamLink.markUnavailable()
      emitRecoveryState()
      openings.dropCallbacks()
    },

    // Why: the kind only gates the local hold; terminal.send gets no kind, so the host classifies desktop bytes itself.
    sendInput(data, inputKind): boolean {
      if (inputKind === 'driving') {
        requestUserWake('key')
      }
      if (releaseThenShouldHold(inputKind)) {
        if (!data) {
          return true
        }
        // Why: earlier input still in size validation reaches the hold later; queue behind it.
        if (inputBatcher.hasPendingValidation()) {
          return inputBatcher.push(data)
        }
        inputBatcher.flush()
        return recoveryInputHold.enqueue(holdEndpoint(), data, inputKind)
      }
      return sendInputNow(data)
    },

    // Why: query replies (CPR/DSR/DA/OSC) are read in raw mode with a short timeout; the 8ms coalescing window would miss it and echo the reply onto the prompt (#7329).
    sendInputImmediate: (data, options): boolean =>
      sendInputImmediateNow(data, options?.suppressWhenHostOwnsQueries ?? true),

    sendInputAccepted(data, inputKind, options) {
      if (inputKind === 'driving') {
        requestUserWake('key')
      }
      if (releaseThenShouldHold(inputKind) && data) {
        if (inputBatcher.hasPendingValidation()) {
          return holdAcceptedAfterValidation(data, inputKind, options)
        }
        inputBatcher.flush()
        return recoveryInputHold.enqueueAccepted(holdEndpoint(), data, inputKind, options)
      }
      return sendInputAcceptedToRuntime(data, inputKind, options)
    },

    // Why: a transport with an armed retry or a parked one owns this pane's recovery; a remount would race it (#21195).
    ownsRecovery() {
      return !bound.destroyed && !bound.ended && recoveryBlocksIo()
    },

    isHoldingInput: shouldHoldInput,

    hasUndeliveredInput() {
      return (
        inputJournal.hasUnacknowledgedInput() ||
        inputBatcher.hasPendingInput() ||
        recoveryInputHold.hasPendingInput() ||
        unconfirmedSends.hasUndeliveredFallback
      )
    },

    claimViewport(cols: number, rows: number): boolean {
      if (!bound.connected || !bound.handle) {
        return false
      }
      rememberViewport(cols, rows)
      if (inputBlocked()) {
        deferViewportForRecovery(true)
        return true
      }
      viewportBatcher.clear()
      sendViewportUpdate(cols, rows, true)
      return true
    },

    isViewportClaimInFlight(): boolean {
      return (
        pendingViewportClaim ||
        (unconfirmedClaim !== null &&
          Date.now() - unconfirmedClaim.sentAt < REMOTE_VIEWPORT_CLAIM_CONFIRM_WINDOW_MS)
      )
    },

    setOutputPaused(paused: boolean): boolean {
      desiredOutputPaused = paused
      if (!bound.connected || !bound.handle) {
        return false
      }
      const stream = streamLink.current(bound.handle)
      const supported = stream?.setOutputPaused(paused) === true
      openings.callbacks.onOutputPauseChanged?.(
        paused,
        supported,
        stream?.reportsPausedOutputDrops?.() === true
      )
      return supported
    },

    setOutputCadence(cadence: TerminalOutputCadence): void {
      desiredOutputCadence = cadence
      if (bound.connected && bound.handle) {
        streamLink.current(bound.handle)?.setOutputCadence(cadence)
      }
    },

    resize(cols: number, rows: number, meta): boolean {
      if (
        !bound.connected &&
        bound.connecting &&
        bound.handle &&
        !bound.ptyId &&
        openings.lastAttach
      ) {
        openings.lastAttach.cols = cols
        openings.lastAttach.rows = rows
        return true
      }
      if (!bound.connected || !bound.handle) {
        return false
      }
      rememberViewport(cols, rows)
      if (inputBlocked()) {
        deferViewportForRecovery(meta?.claim === true)
        return true
      }
      if (meta?.claim) {
        viewportBatcher.clear()
        sendViewportUpdate(cols, rows, true)
        return true
      }
      // Why: xterm fit emits resize bursts on drag/layout-restore; remote runtimes only need the last viewport per frame.
      viewportBatcher.queue(cols, rows)
      return true
    },

    isGridHoldKnown: () => streamLink.isGridHoldKnown(),

    isConnected() {
      return (
        bound.connected &&
        !recoveryBlocksIo() &&
        streamLink.isReady &&
        bound.handle !== null &&
        streamLink.current(bound.handle) !== null
      )
    },

    getRecoveryState,

    // Why: dedup exists to stop one outage spamming the surface; once the user dismisses it, the next occurrence is new information again.
    notifyErrorSurfaceDismissed() {
      shownErrors.dismissAll()
    },

    wakeForUse: (askedToReconnect) => requestUserWake(askedToReconnect ? 'reconnect' : 'reveal'),

    reopenAfterHostReturned() {
      // Why only an idle pane: one already retrying or connected owns its own path back.
      if (bound.connecting || recovery.currentPhase !== 'idle') {
        return false
      }
      return replayLastTransportEntryPoint()
    },

    retryRecovery(askedByUser) {
      userAskedReconnect ||= askedByUser === true
      wakeStopsWhenRefused ||= userAskedReconnect
      if (recovery.hasOwnerRefresh || shownErrors.has(ownerChanged)) {
        const started = recovery.retryNow()
        if (!started) {
          dropUserWakeWithoutAttempt()
        }
        return started
      }
      if (
        !bound.destroyed &&
        !bound.ended &&
        !bound.connected &&
        isWebTerminalSurfaceTabId(tabId ?? '') &&
        recovery.currentPhase === 'disconnected'
      ) {
        // Give replayed attach a fresh deadline; idle cancellation would reset grace and let old held input release arbitrarily late.
        autoRecoveryWindowSpent = false
        recovery.begin()
        if (replayLastTransportEntryPoint()) {
          return true
        }
        recovery.markDisconnected()
      }
      if (
        !bound.destroyed &&
        !bound.ended &&
        !bound.connected &&
        !bound.handle &&
        (terminalCreateNeedsReconciliation || agentSessionRequiresHostAuthorityReplay) &&
        openings.lastConnect &&
        recovery.currentPhase === 'disconnected'
      ) {
        recovery.begin()
        void connectHoldingRestoredInput(openings.lastConnect, true)
        return true
      }
      // Why: online/resume fires a parked retry; the button must not be weaker than an event (#12684).
      if (
        !bound.destroyed &&
        !bound.ended &&
        recovery.currentPhase === 'disconnected' &&
        recovery.retryNow()
      ) {
        return true
      }
      if (
        bound.destroyed ||
        bound.ended ||
        !bound.connected ||
        !bound.handle ||
        recovery.currentPhase !== 'disconnected'
      ) {
        dropUserWakeWithoutAttempt()
        return false
      }
      const recoveryEpoch = recovery.begin()
      scheduleResubscribeAfterTransportClose(
        handleReplacement.effective(bound.handle),
        recoveryEpoch
      )
      return true
    },

    getPtyId() {
      return bound.ptyId
    },

    getConnectionId() {
      return null
    },

    getRuntimeEnvironmentId() {
      return currentRuntimeEnvironmentId
    },

    getExecutionHostId() {
      return executionHost.id
    },

    onExecutionHostChange(listener) {
      return executionHost.onChange(listener)
    },

    getRemotePlatform() {
      return executionHost.platform
    },

    async serializeBuffer(opts) {
      if (!bound.connected || !bound.handle) {
        return null
      }
      if (!(await streamLink.whenReady()) || !bound.handle) {
        return null
      }
      return streamLink.current(bound.handle)?.serializeBuffer(opts) ?? null
    },

    async serializeBufferOutcome(opts): Promise<RemoteRuntimeSnapshotOutcome> {
      if (!bound.connected || !bound.handle) {
        return {
          availability: { kind: 'retry-worthy', cause: 'connection-not-ready' },
          snapshot: null
        }
      }
      const stream = streamLink.current(bound.handle)
      if (!stream) {
        return {
          availability: { kind: 'retry-worthy', cause: 'stream-detached' },
          snapshot: null
        }
      }
      return stream.serializeBufferOutcome(opts)
    },

    destroy() {
      pairing.dispose()
      bound.destroy()
      streamLink.markUnavailable()
      // Always release the gauge even when disconnect consumers throw during failed teardown.
      try {
        this.disconnect()
      } finally {
        outputProcessor.disposePendingSideEffectGauge()
      }
      recovery.dispose()
      inputBatcher.clear()
      viewportBatcher.clear()
    }
  }
  return transport
}
